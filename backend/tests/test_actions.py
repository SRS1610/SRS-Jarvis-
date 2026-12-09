"""The draft-first guarantee: nothing leaves the system without a confirmation record."""
import datetime as dt

import pytest
from sqlalchemy import select

from app import actions, executors
from app.items import NormalizedEvent, NormalizedItem, ingest_items, upsert_events
from app.models import AuditLog, CalendarEvent, Connection, Item, PendingAction

EMAIL = {"to": ["maria.santos@northwind.example"], "subject": "Re: Contract", "body": "Approved."}


def kinds(db, action_id):
    return [r.kind for r in db.execute(select(AuditLog).where(AuditLog.action_id == action_id).order_by(AuditLog.id)).scalars()]


@pytest.fixture
def no_execution(monkeypatch):
    """Fails the test if anything tries to execute a side effect."""
    def boom(*a, **k):
        raise AssertionError("an executor ran without confirmation")
    monkeypatch.setattr(executors, "execute", boom)


def test_propose_only_creates_a_pending_card(db, owner, demo_mode, no_execution, now):
    a = actions.propose(db, owner, "send_email", EMAIL, now=now)
    db.commit()
    assert a.status == "pending" and a.result is None and a.executed_at is None
    assert a.preview == {"channel": "email", "title": "Send email", "to": EMAIL["to"], "subject": "Re: Contract", "body": "Approved."}
    assert kinds(db, a.id) == ["action_proposed"]
    assert db.execute(select(Item).where(Item.direction == "out")).first() is None
    assert actions.propose(db, owner, "send_email", EMAIL, now=now).id == a.id  # identical proposal is not duplicated


def test_confirm_writes_the_confirmation_record_before_executing(db, owner, demo_mode, now, monkeypatch):
    a = actions.propose(db, owner, "send_email", EMAIL, now=now)
    db.commit()
    seen = {}
    real = executors.execute

    def spy(db_, owner_, action, payload, now_):
        fresh = db_.execute(select(AuditLog).where(AuditLog.action_id == action.id).order_by(AuditLog.id)).scalars().all()
        seen["before_execute"] = [r.kind for r in fresh]
        seen["status"] = action.status
        return real(db_, owner_, action, payload, now_)

    monkeypatch.setattr(executors, "execute", spy)
    with pytest.raises(actions.ActionError) as first:  # first use of the email channel needs the extra dialog
        actions.confirm(db, owner, a.id, now=now)
    assert first.value.code == "first_use_required" and first.value.status == 428 and "before_execute" not in seen
    done = actions.confirm(db, owner, a.id, first_use_ack=True, now=now)
    assert seen == {"before_execute": ["action_proposed", "action_confirmed"], "status": "executing"}
    assert done.status == "executed" and done.result["mode"] == "demo" and done.result["delivered_to"] == EMAIL["to"]
    assert kinds(db, a.id) == ["action_proposed", "action_confirmed", "action_executed"]
    assert "email" in owner.pref("confirmed_channels")
    with pytest.raises(actions.ActionError) as again:  # a second click cannot send twice
        actions.confirm(db, owner, a.id, first_use_ack=True, now=now)
    assert again.value.code == "not_pending"
    b = actions.propose(db, owner, "send_email", {**EMAIL, "body": "One more thing."}, now=now)
    assert actions.confirm(db, owner, b.id, now=now).status == "executed"  # no extra dialog after first use


def test_every_executed_action_has_an_earlier_confirmation_record(db, seeded, now):
    """Definition of done: no outbound message and no calendar change without a confirmation in the audit log."""
    ev = db.execute(select(CalendarEvent).where(CalendarEvent.title == "Investor update prep")).scalar_one()
    later = now + dt.timedelta(days=1)
    proposals = [
        ("send_email", EMAIL), ("send_whatsapp", {"to": "+15550100123", "body": "Thursday 9 to 11 works."}),
        ("send_sms", {"to": "+15550100789", "body": "1"}),
        ("create_event", {"title": "Deck review", "start": later.isoformat(), "end": (later + dt.timedelta(minutes=30)).isoformat()}),
        ("move_event", {"event_id": ev.id, "new_start": later.isoformat(), "new_end": (later + dt.timedelta(minutes=45)).isoformat()}),
        ("decline_event", {"event_id": ev.id, "message": "Conflict, sorry."}),
    ]
    for type_, payload in proposals:
        a = actions.propose(db, seeded, type_, payload, now=now)
        db.commit()
        actions.confirm(db, seeded, a.id, first_use_ack=True, now=now)
    executed = db.execute(select(PendingAction).where(PendingAction.status == "executed")).scalars().all()
    assert len(executed) == 6
    for a in executed:
        rows = db.execute(select(AuditLog).where(AuditLog.action_id == a.id).order_by(AuditLog.id)).scalars().all()
        confirmed = next(r for r in rows if r.kind == "action_confirmed")
        ran = next(r for r in rows if r.kind == "action_executed")
        assert confirmed.actor == "owner" and confirmed.id < ran.id
    # ...and nothing that is still pending or cancelled left a trace outside the queue.
    planner_fix = actions.propose(db, seeded, "send_email", {**EMAIL, "subject": "never sent"}, now=now)
    actions.cancel(db, seeded, planner_fix.id)
    assert kinds(db, planner_fix.id) == ["action_proposed", "action_cancelled"]
    assert db.execute(select(Item).where(Item.subject == "never sent")).first() is None


@pytest.mark.parametrize("type_,payload", [
    ("send_email", {"to": ["not-an-email"], "subject": "s", "body": "b"}),
    ("send_email", {"to": [], "subject": "s", "body": "b"}),
    ("send_email", {**EMAIL, "bcc": ["x@y.example"]}),  # unknown fields are refused, not ignored
    ("send_whatsapp", {"to": "0917 123 4567", "body": "hi"}),
    ("send_whatsapp", {"to": "+15550100123"}),
    ("send_sms", {"to": "+15550100123", "body": ""}),
    ("create_event", {"title": "x", "start": "2026-12-10T10:00:00Z", "end": "2026-12-10T09:00:00Z"}),
    ("create_event", {"title": "x", "start": "tomorrow", "end": "later"}),
    ("delete_everything", {}),
])
def test_invalid_payloads_are_rejected(db, owner, type_, payload, now):
    with pytest.raises(actions.ActionError) as e:
        actions.propose(db, owner, type_, payload, now=now)
    assert e.value.status == 422


def test_payload_is_revalidated_at_confirmation_time(db, owner, demo_mode, now):
    start = now + dt.timedelta(hours=3)
    ev = upsert_events(db, owner, None, [NormalizedEvent(external_id="e1", title="Sync", start=start, end=start + dt.timedelta(hours=1))])[0]
    a = actions.propose(db, owner, "decline_event", {"event_id": ev.id}, now=now)
    b = actions.propose(db, owner, "move_event", {"event_id": ev.id, "new_start": (start + dt.timedelta(hours=1)).isoformat(),
                                                  "new_end": (start + dt.timedelta(hours=2)).isoformat()}, now=now)
    db.commit()
    with pytest.raises(actions.ActionError) as stale:  # the world moved on: the new time is now in the past
        actions.confirm(db, owner, b.id, first_use_ack=True, now=start + dt.timedelta(hours=1, minutes=1))
    assert stale.value.code in ("in_past", "event_past")
    ev.status = "cancelled"
    db.commit()
    with pytest.raises(actions.ActionError) as gone:
        actions.confirm(db, owner, a.id, first_use_ack=True, now=now)
    assert gone.value.code == "event_not_found" and a.status == "pending"
    a.payload = {"event_id": ev.id, "surprise": True}  # a tampered stored payload cannot pass either
    db.commit()
    with pytest.raises(actions.ActionError) as bad:
        actions.confirm(db, owner, a.id, first_use_ack=True, now=now)
    assert bad.value.code == "invalid_payload"
    assert "action_confirmed" not in kinds(db, a.id) + kinds(db, b.id)


def test_whatsapp_24_hour_window_is_enforced_on_confirm(db, owner, demo_mode, now):
    ingest_items(db, owner, None, [NormalizedItem(source="whatsapp", external_id="w1", thread_id="wa:+15550100123", sender="+15550100123",
                                                  received_at=now - dt.timedelta(hours=30), body="hello?")], now=now)
    free = actions.propose(db, owner, "send_whatsapp", {"to": "+15550100123", "body": "Hi, sorry for the delay."}, now=now)
    db.commit()
    with pytest.raises(actions.ActionError) as closed:
        actions.confirm(db, owner, free.id, first_use_ack=True, now=now)
    assert closed.value.code == "wa_window_closed"
    edited = actions.edit(db, owner, free.id, {"to": "+15550100123", "template": {"name": "follow_up", "language": "en", "params": ["Alex"]}})
    db.commit()
    assert actions.confirm(db, owner, edited.id, first_use_ack=True, now=now).status == "executed"  # approved template is allowed


def test_edit_and_cancel(db, owner, demo_mode, now):
    a = actions.propose(db, owner, "send_email", EMAIL, now=now)
    edited = actions.edit(db, owner, a.id, {**EMAIL, "body": "Approved, with one change."})
    assert edited.preview["body"] == "Approved, with one change." and kinds(db, a.id) == ["action_proposed", "action_edited"]
    with pytest.raises(actions.ActionError):
        actions.edit(db, owner, a.id, {**EMAIL, "to": ["nope"]})
    actions.cancel(db, owner, a.id)
    for fn in (lambda: actions.confirm(db, owner, a.id, first_use_ack=True, now=now), lambda: actions.cancel(db, owner, a.id),
               lambda: actions.edit(db, owner, a.id, EMAIL)):
        with pytest.raises(actions.ActionError) as e:
            fn()
        assert e.value.code == "not_pending"
    with pytest.raises(actions.ActionError) as missing:
        actions.confirm(db, owner, "nope", now=now)
    assert missing.value.status == 404


def test_live_failure_is_recorded_and_nothing_is_marked_sent(db, owner, now):
    """Live mode with no Google connection: the confirmation is logged, the failure is logged, no message exists."""
    a = actions.propose(db, owner, "send_email", EMAIL, now=now)
    db.commit()
    out = actions.confirm(db, owner, a.id, first_use_ack=True, now=now)
    assert out.status == "failed" and "not connected" in out.error.lower()
    assert kinds(db, a.id) == ["action_proposed", "action_confirmed", "action_failed"]
    assert "email" not in (owner.pref("confirmed_channels") or [])


def test_live_send_uses_the_stored_token_only_after_confirm(db, owner, now, monkeypatch):
    from app.connectors import google
    from app.connectors.base import store_secrets

    conn = Connection(owner_id=owner.id, provider="google", scopes=[*google.READ_SCOPES, google.SCOPE_GMAIL_SEND])
    db.add(conn)
    db.flush()
    store_secrets(db, conn, {"access_token": "t", "expires_at": 9e12})
    sent = []
    monkeypatch.setattr(google.GoogleClient, "send_email", lambda self, to, subject, body, cc=None, **kw: sent.append((to, subject)) or {"id": "m1"})
    a = actions.propose(db, owner, "send_email", EMAIL, now=now)
    db.commit()
    assert sent == []
    done = actions.confirm(db, owner, a.id, first_use_ack=True, now=now)
    assert sent == [(EMAIL["to"], "Re: Contract")] and done.result == {"mode": "live", "message_id": "m1", "delivered_to": EMAIL["to"]}
