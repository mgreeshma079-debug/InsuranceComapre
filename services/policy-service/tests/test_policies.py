from conftest import as_user, make_quote

NOMINEE = {"name": "Asha", "relation": "spouse"}


def _create(client, qid, uid="u1"):
    return client.post("/policies", headers=as_user(uid), json={"quote_id": qid, "nominee": NOMINEE})


def test_create_uses_server_side_premium(client):
    qid = make_quote()
    r = client.post("/policies", headers=as_user(), json={"quote_id": qid, "nominee": NOMINEE, "premium": 1})
    assert r.status_code == 422  # client cannot send premium
    r = _create(client, qid)
    assert r.status_code == 201
    assert r.json()["premium"] == 12345.67 and r.json()["status"] == "PENDING_PAYMENT"


def test_expired_quote_rejected(client):
    assert _create(client, make_quote(expired=True)).status_code == 410


def test_quote_cannot_be_reused_by_another_user(client):
    qid = make_quote()
    first = _create(client, qid, "u1")
    assert _create(client, qid, "u1").json()["id"] == first.json()["id"]  # idempotent for owner
    assert _create(client, qid, "u2").status_code == 409


def test_idor_other_user_gets_404(client):
    pid = _create(client, make_quote()).json()["id"]
    assert client.get(f"/policies/{pid}", headers=as_user("u1")).status_code == 200
    assert client.get(f"/policies/{pid}", headers=as_user("u2")).status_code == 404
    assert client.get(f"/policies/{pid}", headers=as_user("agent-1", "agent")).status_code == 200


def test_only_service_role_can_activate(client):
    pid = _create(client, make_quote()).json()["id"]
    assert client.post(f"/policies/{pid}/activate", headers=as_user("u1"), json={"payment_id": "pay_1"}).status_code == 403
    assert client.post(f"/policies/{pid}/activate", headers=as_user("u1", "admin"), json={"payment_id": "pay_1"}).status_code == 403
    r = client.post(f"/policies/{pid}/activate", headers=as_user("svc-payment", "service"), json={"payment_id": "pay_1"})
    assert r.status_code == 200 and r.json()["status"] == "ACTIVE" and r.json()["end_date"]


def test_travel_policy_end_date(client):
    qid = make_quote(category="travel", details={"days": 10, "region": "asia"})
    pid = _create(client, qid).json()["id"]
    r = client.post(f"/policies/{pid}/activate", headers=as_user("svc", "service"), json={"payment_id": "pay_t"})
    from datetime import date
    assert (date.fromisoformat(r.json()["end_date"]) - date.fromisoformat(r.json()["start_date"])).days == 10


def test_list_only_own(client):
    _create(client, make_quote(), "lister")
    items = client.get("/policies", headers=as_user("lister")).json()["items"]
    assert items and all(p["user_id"] == "lister" for p in items)
    # customers cannot escalate with ?all=true
    items = client.get("/policies?all=true", headers=as_user("lister")).json()["items"]
    assert all(p["user_id"] == "lister" for p in items)


def test_buying_requires_verified_kyc(client):
    from conftest import KYC
    KYC["no-kyc"] = "DOCUMENT_REQUIRED"
    r = client.post("/policies", headers=as_user("no-kyc"), json={"quote_id": make_quote(), "nominee": NOMINEE})
    assert r.status_code == 403 and r.json()["error"] == "kyc_required"
    assert r.json()["details"]["kyc_status"] == "DOCUMENT_REQUIRED"
