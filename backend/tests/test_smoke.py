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
