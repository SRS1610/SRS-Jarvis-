"""Any other mailbox: IMAP to read the inbox, SMTP to send replies the owner confirmed.

Signs in with the mailbox address and an app password (most providers require one once two-step sign-in is
on). Reading never changes the mailbox: the inbox is opened read-only and bodies are fetched with
BODY.PEEK, so nothing is marked as read. Mail arrives by polling, like Gmail without push.

Items from these mailboxes use the email channel ("gmail" in Item.source, which names the channel, not the
provider); Item.connection_id says which mailbox a message came to, and replies leave from that mailbox.
"""
from __future__ import annotations

import contextlib
import datetime as dt
import email
import email.policy
import imaplib
import re
from collections.abc import Callable
from email.message import EmailMessage
from email.utils import formatdate, getaddresses, make_msgid, parseaddr, parsedate_to_datetime
from typing import Any

from ..items import NormalizedItem
from .base import ConnectorError
from .google import _strip_html

FIRST_SYNC_DAYS = 14
MAX_PER_SYNC = 200

# Well-known servers, so most owners only type their address and app password. Anything else starts from
# imap.<domain> / smtp.<domain>, and every field can be changed before connecting.
PRESETS: dict[str, tuple[str, int, str, int]] = {
    "gmail.com": ("imap.gmail.com", 993, "smtp.gmail.com", 587),
    "googlemail.com": ("imap.gmail.com", 993, "smtp.gmail.com", 587),
    "outlook.com": ("outlook.office365.com", 993, "smtp.office365.com", 587),
    "hotmail.com": ("outlook.office365.com", 993, "smtp.office365.com", 587),
    "live.com": ("outlook.office365.com", 993, "smtp.office365.com", 587),
    "yahoo.com": ("imap.mail.yahoo.com", 993, "smtp.mail.yahoo.com", 465),
    "icloud.com": ("imap.mail.me.com", 993, "smtp.mail.me.com", 587),
    "me.com": ("imap.mail.me.com", 993, "smtp.mail.me.com", 587),
    "fastmail.com": ("imap.fastmail.com", 993, "smtp.fastmail.com", 465),
    "zoho.com": ("imap.zoho.com", 993, "smtp.zoho.com", 465),
}


def guess_servers(address: str) -> dict[str, Any]:
    domain = address.rsplit("@", 1)[-1].strip().lower() if "@" in address else ""
    imap_host, imap_port, smtp_host, smtp_port = PRESETS.get(domain, (f"imap.{domain}", 993, f"smtp.{domain}", 587))
    return {"imap_host": imap_host if domain else "", "imap_port": imap_port,
            "smtp_host": smtp_host if domain else "", "smtp_port": smtp_port, "known": domain in PRESETS}


class ImapClient:
    """secrets: address, password, imap_host, imap_port, smtp_host, smtp_port (and optionally username)."""

    def __init__(self, secrets: dict[str, Any], factory: Callable[..., imaplib.IMAP4] | None = None):
        self.s = secrets
        self.factory = factory

    @property
    def user(self) -> str:
        return str(self.s.get("username") or self.s["address"])

    def _open(self) -> imaplib.IMAP4:
        host, port = self.s["imap_host"], int(self.s.get("imap_port") or 993)
        try:
            if self.factory is not None:
                m = self.factory(host, port)
            elif port == 143:
                m = imaplib.IMAP4(host, port, timeout=20)
                m.starttls()
            else:
                m = imaplib.IMAP4_SSL(host, port, timeout=20)
        except (OSError, imaplib.IMAP4.error) as e:
            raise ConnectorError(f"Could not reach the mail server {host} on port {port}.") from e
        try:
            m.login(self.user, self.s["password"])
        except imaplib.IMAP4.error as e:
            raise ConnectorError(f"{host} refused the address or app password. Many providers need an app password "
                                 "here, not your usual one.") from e
        return m

    def check(self) -> None:
        """Proves the address and password work and the inbox can be opened, before anything is stored."""
        m = self._open()
        try:
            typ, _ = m.select("INBOX", readonly=True)
            if typ != "OK":
                raise ConnectorError("The mailbox has no inbox Jarvis can open.")
        finally:
            _close(m)

    def sync(self, state: dict[str, Any], now: dt.datetime, max_messages: int = MAX_PER_SYNC) -> tuple[list[NormalizedItem], dict[str, Any]]:
        """New messages in the inbox since the last sync (the last 14 days the first time)."""
        m = self._open()
        try:
            typ, _ = m.select("INBOX", readonly=True)
            if typ != "OK":
                raise ConnectorError("The mailbox has no inbox Jarvis can open.")
            validity = _first(m.response("UIDVALIDITY")[1])
            last = int(state.get("last_uid") or 0) if state.get("uidvalidity") == validity else 0
            if last:
                typ, data = m.uid("SEARCH", "UID", f"{last + 1}:*")
            else:
                since = (now - dt.timedelta(days=FIRST_SYNC_DAYS)).strftime("%d-%b-%Y")
                typ, data = m.uid("SEARCH", "SINCE", since)
            if typ != "OK":
                raise ConnectorError("The mail server would not list the inbox.")
            uids = sorted(int(u) for u in (data[0] or b"").split() if int(u) > last)[-max_messages:]
            out: list[NormalizedItem] = []
            for uid in uids:
                typ, parts = m.uid("FETCH", str(uid), "(FLAGS BODY.PEEK[])")
                if typ != "OK":
                    continue
                for part in parts:
                    if isinstance(part, tuple) and len(part) == 2:
                        flags = re.search(rb"FLAGS \(([^)]*)\)", part[0])
                        out.append(parse_message(part[1], self.s["address"], uid=f"{validity}:{uid}",
                                                 seen=b"\\Seen" in (flags.group(1) if flags else b"")))
            new_state = {"uidvalidity": validity, "last_uid": max([last, *uids])}
            return out, new_state
        finally:
            _close(m)

    def send(self, to: list[str], subject: str, body: str, cc: list[str] | None = None,
             in_reply_to: str | None = None) -> str:
        """Send through the mailbox's own SMTP server. Returns the Message-ID."""
        from ..mail import MailError, deliver

        address = self.s["address"]
        msg = EmailMessage()
        msg["From"], msg["To"], msg["Subject"] = address, ", ".join(to), subject
        if cc:
            msg["Cc"] = ", ".join(cc)
        if in_reply_to:
            msg["In-Reply-To"] = msg["References"] = in_reply_to
        msg["Date"] = formatdate(localtime=False)
        msg["Message-ID"] = mid = make_msgid(domain=address.rsplit("@", 1)[-1])
        msg.set_content(body)
        port = int(self.s.get("smtp_port") or 587)
        try:
            deliver(msg, self.s["smtp_host"], port, ssl=port == 465, user=self.user, password=self.s["password"])
        except MailError as e:
            raise ConnectorError(str(e)) from e
        return mid


def _first(values: list[Any] | None) -> str:
    v = (values or [b""])[0]
    return (v.decode() if isinstance(v, bytes) else str(v or "")).strip()


def _close(m: imaplib.IMAP4) -> None:
    with contextlib.suppress(Exception):  # the work is done; a failed goodbye changes nothing
        m.logout()


def _text(msg: email.message.Message) -> str:
    if not isinstance(msg, EmailMessage):
        return ""
    part = msg.get_body(preferencelist=("plain", "html"))
    if part is None:
        return ""
    try:
        content = part.get_content()
    except (LookupError, ValueError):
        payload = part.get_payload(decode=True)
        content = payload.decode("utf-8", "replace") if isinstance(payload, bytes) else ""
    if part.get_content_subtype() == "html":
        content = _strip_html(content)
    return re.sub(r"\n{3,}", "\n\n", content.replace("\r\n", "\n")).strip()


def parse_message(raw: bytes, mailbox: str, *, uid: str, seen: bool) -> NormalizedItem:
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    name, addr = parseaddr(str(msg.get("From", "")))
    try:
        received = parsedate_to_datetime(str(msg["Date"]))
        if received.tzinfo is None:
            received = received.replace(tzinfo=dt.UTC)
    except (TypeError, ValueError, KeyError):
        received = dt.datetime.now(dt.UTC)
    mid = str(msg.get("Message-ID", "")).strip()
    refs = str(msg.get("References", "")).split()
    root = refs[0] if refs else str(msg.get("In-Reply-To", "")).strip() or mid or f"uid:{uid}"
    tags = []
    if msg.get("List-Unsubscribe") or str(msg.get("Precedence", "")).lower() == "bulk":
        tags.append("bulk")
    if not seen:
        tags.append("unread")
    if mid:
        tags.append(f"mid:{mid}")
    recipients = [a for _, a in getaddresses([str(msg.get("To", "")), str(msg.get("Cc", ""))]) if a]
    return NormalizedItem(
        source="gmail", external_id=f"imap:{mailbox.lower()}:{uid}", thread_id=f"imap:{root}",
        sender=addr or "unknown", sender_name=name, recipients=recipients,
        received_at=received.astimezone(dt.UTC), subject=str(msg.get("Subject", "")) or "(no subject)",
        body=_text(msg), direction="out" if addr.lower() == mailbox.lower() else "in", labels=tags,
    )
