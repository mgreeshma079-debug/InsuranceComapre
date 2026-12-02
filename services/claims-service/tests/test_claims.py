from datetime import date, timedelta

from conftest import as_user, make_policy

DESC = "Admitted to hospital after a road accident, three nights stay with surgery."


def _claim(pid, amount=25_000.5, uid="u1", incident=None):
    return {"policy_id": pid, "claim_type": "hospitalisation", "claim_amount": amount, "description": DESC,
            "incident_date": (incident or date.today() - timedelta(days=3)).isoformat()}


def test_file_claim_hides_fraud_internals_from_customer(client):
    r = client.post("/claims", headers=as_user(), json=_claim(make_policy()))
    assert r.status_code == 201
    body = r.json()
    assert body["status"] == "SUBMITTED"
    assert "fraud_score" not in body


def test_cannot_claim_on_someone_elses_policy(client):
    assert client.post("/claims", headers=as_user("u2"), json=_claim(make_policy("u1"))).status_code == 404


def test_inactive_policy_and_out_of_coverage(client):
    assert client.post("/claims", headers=as_user(), json=_claim(make_policy(status="PENDING_PAYMENT"))).status_code == 409
    old = date.today() - timedelta(days=400)
    assert client.post("/claims", headers=as_user(), json=_claim(make_policy(), incident=old)).status_code == 422
    assert client.post("/claims", headers=as_user(), json=_claim(make_policy(), amount=900_000)).status_code == 422


def test_suspicious_claim_is_flagged(client):
    pid = make_policy(owner="u9", started_days_ago=5)
    r = client.post("/claims", headers=as_user("u9"), json={**_claim(pid, amount=480_000, uid="u9"),
                                                            "description": "lost all things suddenly"})
    assert r.status_code == 201 and r.json()["status"] == "FLAGGED"
    staff_view = client.get(f"/claims/{r.json()['id']}", headers=as_user("agent1", "agent")).json()
    assert staff_view["fraud_score"] >= 0.6 and "incident_soon_after_inception" in staff_view["fraud_reasons"]


def test_decision_rbac_and_settlement(client):
    cid = client.post("/claims", headers=as_user(), json=_claim(make_policy())).json()["id"]
    decision = {"decision": "APPROVED", "approved_amount": 20000, "note": "docs verified"}
    assert client.post(f"/claims/{cid}/decision", headers=as_user("u1"), json=decision).status_code == 403
    assert client.post(f"/claims/{cid}/settle", headers=as_user("agent1", "agent")).status_code == 403
    assert client.post(f"/claims/{cid}/decision", headers=as_user("agent1", "agent"),
                       json={**decision, "approved_amount": 99_999}).status_code == 422
    r = client.post(f"/claims/{cid}/decision", headers=as_user("agent1", "agent"), json=decision)
    assert r.status_code == 200 and r.json()["status"] == "APPROVED"
    r = client.post(f"/claims/{cid}/settle", headers=as_user("admin1", "admin"))
    assert r.json()["status"] == "SETTLED"


def test_customer_lists_only_own_claims(client):
    client.post("/claims", headers=as_user("solo"), json=_claim(make_policy("solo")))
    items = client.get("/claims", headers=as_user("solo")).json()["items"]
    assert items and all(c["user_id"] == "solo" for c in items)
