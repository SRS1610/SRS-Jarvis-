import json


def test_health_and_me(anon):
    assert anon.get("/health").json()["ok"] is True
    me = anon.get("/auth/me").json()
    assert me["authenticated"] is False and me["llm"] == "scripted"


def test_demo_world_endpoints(api, seeded, db):
    assert api.get("/auth/me").json()["owner"]["name"] == "Alex Rivera"
    plan = api.get("/plan/today").json()["plan"]
    assert len(plan["priorities"]) == 3 and plan["conflicts"]
    assert api.get("/brief").json()["spoken_summary"]
    assert api.get("/items?filter=needs_reply").json()["counts"]["needs_reply"] >= 5
    assert api.get("/calendar").json()["events"]
    assert len(api.get("/insights/facts").json()["facts"]) >= 3
    assert api.get("/insights/metrics").json()["trend"]
    assert api.get("/actions").json()["actions"]
    assert api.get("/connections").json()["providers"][0]["connection"]["demo"] is True
    assert api.get("/tasks").json()["tasks"]
    assert api.get("/audit").json()["chain_ok"] is True
    assert api.get("/voice/config").json() == {"tts": "browser", "stt": "browser", "tts_pinned": False, "available_tts": ["browser"]}
    r = api.post("/chat/stream", json={"text": "What needs my reply today?"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    events = [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]
    assert [e["type"] for e in events][0] == "start" and events[-1]["type"] == "done"
    assert any(e["type"] == "tool_result" and e["name"] == "search_inbox" for e in events)
    export = api.get("/settings/export")
    assert export.status_code == 200 and "secrets_enc" not in export.text


def test_a_developers_env_file_is_read_by_the_app_but_never_by_a_test_run(tmp_path, monkeypatch):
    from app import config

    (tmp_path / ".env").write_text("RETENTION_DAYS=1\nSMTP_URL=smtp://mail.example.invalid:587\nOPENAI_API_KEY=sk-from-a-real-env-file\n")
    monkeypatch.chdir(tmp_path)
    fresh = config.get_settings.__wrapped__  # past the cache, as a new process would load them

    hermetic = fresh()  # ENV=test
    assert (hermetic.retention_days, hermetic.smtp_url, hermetic.openai_api_key) == (30, None, None)

    monkeypatch.setenv("ENV", "dev")
    assert fresh().retention_days == 1 and fresh().openai_api_key == "sk-from-a-real-env-file"
    monkeypatch.setenv("JARVIS_NO_ENV_FILE", "1")  # what the end-to-end run sets for its API process
    assert fresh().retention_days == 30 and fresh().openai_api_key is None


def test_a_comment_after_an_empty_value_is_not_taken_as_the_value(monkeypatch, caplog):
    """Docker Compose passes `KEY=   # note` on as "# note". It must not become a key or a secret."""
    from app import config

    monkeypatch.setenv("ANTHROPIC_API_KEY", "# empty = offline stand-in")
    monkeypatch.setenv("WHATSAPP_APP_SECRET", "  # verifies every webhook delivery")
    monkeypatch.setenv("SMTP_URL", "# smtp://user:pass@host:587")
    monkeypatch.setenv("RETENTION_DAYS", "# days")
    monkeypatch.setenv("OWNER_NAME", "Sam # the owner")  # a "#" inside a real value is left alone
    with caplog.at_level("WARNING", logger="jarvis.config"):
        s = config.get_settings.__wrapped__()
    assert (s.anthropic_api_key, s.whatsapp_app_secret, s.smtp_url, s.retention_days) == (None, None, None, 30)
    assert s.owner_name == "Sam # the owner"
    assert "ANTHROPIC_API_KEY" in caplog.text and "WHATSAPP_APP_SECRET" in caplog.text and "OWNER_NAME" not in caplog.text


def test_a_streamed_turn_leaves_no_tracing_error_in_the_log(api, seeded, caplog):
    """A streamed reply is produced step by step, each step in its own copy of the context. A span that
    was made "current" around it could not be un-set where it was set, and every turn logged an error."""
    with caplog.at_level("ERROR"):
        r = api.post("/chat/stream", json={"text": "What needs my reply today?"})
    assert r.status_code == 200 and '"type": "done"' in r.text
    assert [rec.getMessage() for rec in caplog.records if rec.levelname == "ERROR"] == []
