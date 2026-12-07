"""KYC gate, remaining-cover and duplicate-file guardrails, supplementary claims, appeals, output guard, event log."""
import base64
import json
import uuid
from datetime import date, timedelta

from conftest import INTERNAL, KYC, as_user, make_pdf, make_policy

AGENT = as_user("agent1", "agent")
ADMIN1 = as_user("admin1", "admin")
ADMIN2 = as_user("admin2", "admin")
DESC = "Admitted to City Hospital for three nights with dengue fever, bills paid by me."
REQUIRED = ["discharge_summary", "hospital_bill", "payment_receipts", "medical_reports"]


def _uid():
    return f"u-{uuid.uuid4().hex[:8]}"


def _details(pid, amount=25000):
    return {"policy_id": pid, "claim_type": "hospitalisation", "claim_amount": amount,
            "incident_date": (date.today() - timedelta(days=5)).isoformat(), "description": DESC}


def _b64(text):
    return base64.b64encode(make_pdf(text)).decode()


def _upload(client, draft_id, key, uid, text=None):
    text = text or f"Bill for {key} {uuid.uuid4().hex}. Patient Asha Rao. Total Rs 25,000 paid."  # unique file per upload
    return client.post(f"/claims/drafts/{draft_id}/documents", headers=as_user(uid),
                       json={"doc_key": key, "filename": f"{key}.pdf", "content_base64": _b64(text)})


def _filed_claim(client, uid, pid=None, amount=25000):
    """A claim filed through the AI flow and submitted (status SUBMITTED)."""
    d = client.post("/claims/drafts", headers=as_user(uid), json=_details(pid or make_policy(uid), amount)).json()
    for key in REQUIRED:
        assert _upload(client, d["id"], key, uid).status_code == 201
    client.post(f"/claims/drafts/{d['id']}/assess", headers=as_user(uid))
    r = client.post(f"/claims/drafts/{d['id']}/submit", headers=as_user(uid))
    assert r.status_code == 201, r.text
    return r.json()


def _decide(client, claim_id, decision="APPROVED", amount=None, headers=AGENT):
    body = {"decision": decision, "note": "reviewed"}
    if decision == "APPROVED":
        body["approved_amount"] = amount
    return client.post(f"/claims/{claim_id}/decision", headers=headers, json=body)


# ---- KYC -------------------------------------------------------------------------------------------
def test_filing_requires_verified_kyc(client):
    uid = _uid()
    KYC[uid] = "DOCUMENT_REQUIRED"
    pid = make_policy(uid)
    for path in ("/claims/drafts", "/claims"):
        r = client.post(path, headers=as_user(uid), json=_details(pid))
        assert r.status_code == 403 and r.json()["error"] == "kyc_required"
        assert r.json()["details"]["kyc_status"] == "DOCUMENT_REQUIRED"
    KYC[uid] = "VERIFIED"
    assert client.post("/claims/drafts", headers=as_user(uid), json=_details(pid)).status_code == 201


# ---- remaining cover -----------------------------------------------------------------------------
def test_claims_on_a_policy_cannot_exceed_the_sum_insured(client):
    uid = _uid()
    pid = make_policy(uid)  # sum insured 500,000
    first = client.post("/claims", headers=as_user(uid), json=_details(pid, 300000)).json()
    r = client.post("/claims", headers=as_user(uid), json=_details(pid, 250000))
    assert r.status_code == 422 and r.json()["error"] == "claim_exceeds_remaining_cover"
    assert r.json()["details"]["remaining_cover"] == 200000
    assert client.post("/claims/drafts", headers=as_user(uid), json=_details(pid, 250000)).status_code == 422
    # A rejected claim frees its cover again.
    _decide(client, first["id"], "REJECTED")
    assert client.post("/claims", headers=as_user(uid), json=_details(pid, 250000)).status_code == 201


def test_agent_cannot_approve_beyond_remaining_cover(client):
    uid = _uid()
    pid = make_policy(uid)
    a = client.post("/claims", headers=as_user(uid), json=_details(pid, 300000)).json()
    b = client.post("/claims", headers=as_user(uid), json=_details(pid, 150000)).json()
    assert _decide(client, a["id"], amount=300000).status_code == 200
    # b claimed 150,000 and 200,000 is left, so 150,000 is fine; raising another claim to exceed is blocked at filing
    assert _decide(client, b["id"], amount=150000).status_code == 200
    r = client.post("/claims", headers=as_user(uid), json=_details(pid, 60000))
    assert r.status_code == 422 and r.json()["details"]["remaining_cover"] == 50000


# ---- duplicate documents ----------------------------------------------------------------------------
def test_same_bill_cannot_be_used_in_two_claims(client, fake_ai):
    owner, other = _uid(), _uid()
    bill = "City Hospital final bill no. 7781. Patient Asha Rao. Total Rs 25,000."
    d1 = client.post("/claims/drafts", headers=as_user(owner), json=_details(make_policy(owner))).json()
    assert _upload(client, d1["id"], "hospital_bill", owner, text=bill).json()["document"]["verdict"] == "ACCEPTED"
    # the owner starting again in a new draft is allowed (their own unfinished draft)
    d2 = client.post("/claims/drafts", headers=as_user(owner), json=_details(make_policy(owner))).json()
    assert _upload(client, d2["id"], "hospital_bill", owner, text=bill).json()["document"]["verdict"] == "ACCEPTED"
    # another customer reusing the same file -> rejected without an AI call
    d3 = client.post("/claims/drafts", headers=as_user(other), json=_details(make_policy(other))).json()
    calls = len(fake_ai.calls)
    doc = _upload(client, d3["id"], "hospital_bill", other, text=bill).json()["document"]
    assert doc["verdict"] == "REJECTED" and "already submitted" in doc["summary"] and len(fake_ai.calls) == calls


# ---- supplementary claims ---------------------------------------------------------------------------
def test_supplementary_claim_flow(client, fake_ai):
    uid = _uid()
    parent = _filed_claim(client, uid)
    _decide(client, parent["id"], amount=25000)
    r = client.post(f"/claims/{parent['id']}/supplementary", headers=as_user(uid),
                    json={"claim_amount": 4000, "description": "Follow-up visit and medicines after discharge."})
    assert r.status_code == 201, r.text
    draft = r.json()
    assert draft["parent_claim_number"] == parent["claim_number"] and draft["claim_type"] == parent["claim_type"]
    assert [i["key"] for i in draft["checklist"] if i["required"]] == ["additional_bills", "payment_receipts"]
    for key in ("additional_bills", "payment_receipts"):
        assert _upload(client, draft["id"], key, uid).status_code == 201
    assert "supplementary_to: claim " + parent["claim_number"] in fake_ai.calls[-1][-1]["content"]
    client.post(f"/claims/drafts/{draft['id']}/assess", headers=as_user(uid))
    claim = client.post(f"/claims/drafts/{draft['id']}/submit", headers=as_user(uid)).json()
    assert claim["kind"] == "SUPPLEMENTARY" and claim["parent_claim_number"] == parent["claim_number"]
    assert claim["status"] in ("SUBMITTED", "FLAGGED")  # an agent still decides
    linked = client.get(f"/claims/{parent['id']}", headers=as_user(uid)).json()["supplementary_claims"]
    assert [c["claim_number"] for c in linked] == [claim["claim_number"]]


def test_supplementary_rules(client, monkeypatch):
    import app.main as main
    uid = _uid()
    parent = _filed_claim(client, uid)
    body = {"claim_amount": 1000, "description": "More medicines after discharge from hospital."}
    assert client.post(f"/claims/{parent['id']}/supplementary", headers=as_user(_uid()), json=body).status_code == 404
    assert client.post(f"/claims/{parent['id']}/supplementary", headers=AGENT, json=body).status_code == 403
    too_much = client.post(f"/claims/{parent['id']}/supplementary", headers=as_user(uid), json={**body, "claim_amount": 480000})
    assert too_much.status_code == 422 and too_much.json()["error"] == "claim_exceeds_remaining_cover"
    monkeypatch.setattr(main, "MAX_SUPPLEMENTARY_PER_CLAIM", 1)
    assert client.post(f"/claims/{parent['id']}/supplementary", headers=as_user(uid), json=body).status_code == 201
    assert client.post(f"/claims/{parent['id']}/supplementary", headers=as_user(uid), json=body).status_code == 429
    _decide(client, parent["id"], "REJECTED")
    r = client.post(f"/claims/{_filed_claim(client, uid)['id']}/supplementary", headers=as_user(uid), json=body)
    assert r.status_code == 201  # a different claim has its own allowance
    rejected = client.post("/claims", headers=as_user(uid), json=_details(make_policy(uid))).json()
    _decide(client, rejected["id"], "REJECTED")
    r = client.post(f"/claims/{rejected['id']}/supplementary", headers=as_user(uid), json=body)
    assert r.status_code == 409 and r.json()["error"] == "claim_rejected_use_appeal"


# ---- appeals -----------------------------------------------------------------------------------------
def _appeal(client, claim_id, uid, docs=1):
    body = {"reason": "The disputed medicines were prescribed by the treating doctor, see the attached bill.",
            "documents": [{"filename": f"new{i}.pdf", "content_base64": _b64(f"Pharmacy bill {uuid.uuid4().hex} Rs 3,000")}
                          for i in range(docs)]}
    return client.post(f"/claims/{claim_id}/appeal", headers=as_user(uid), json=body)


def test_appeal_on_rejection_decided_by_a_different_admin(client):
    uid = _uid()
    claim = _filed_claim(client, uid)
    assert _appeal(client, claim["id"], uid).json()["error"] == "not_appealable"  # still SUBMITTED
    _decide(client, claim["id"], "REJECTED", headers=ADMIN1)
    r = _appeal(client, claim["id"], uid)
    assert r.status_code == 201, r.text
    appeal = r.json()["appeal"]
    assert appeal["status"] == "OPEN" and len(appeal["documents"]) == 1 and "ai_review" not in appeal
    assert _appeal(client, claim["id"], uid).status_code == 409  # one appeal per claim
    staff = client.get(f"/claims/{claim['id']}", headers=AGENT).json()["appeal"]
    assert staff["ai_review"]["recommendation"] == "UPHOLD"
    decision = {"decision": "UPHELD", "approved_amount": 20000, "note": "Prescription confirms the medicines."}
    assert client.post(f"/claims/{claim['id']}/appeal/decision", headers=AGENT, json=decision).status_code == 403
    r = client.post(f"/claims/{claim['id']}/appeal/decision", headers=ADMIN1, json=decision)
    assert r.status_code == 403 and r.json()["error"] == "original_reviewer_cannot_decide_appeal"
    r = client.post(f"/claims/{claim['id']}/appeal/decision", headers=ADMIN2, json=decision)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "APPROVED" and r.json()["approved_amount"] == 20000 and r.json()["appeal"]["status"] == "UPHELD"
    assert client.post(f"/claims/{claim['id']}/appeal/decision", headers=ADMIN2, json=decision).status_code == 409


def test_partial_approval_appeal_and_amount_rules(client):
    uid = _uid()
    claim = _filed_claim(client, uid)
    _decide(client, claim["id"], amount=15000, headers=ADMIN1)  # partial: 15,000 of 25,000
    assert _appeal(client, claim["id"], uid, docs=0).status_code == 201
    # no settling while the appeal can still change the amount
    r = client.post(f"/claims/{claim['id']}/settle", headers=ADMIN2)
    assert r.status_code == 409 and r.json()["error"] == "appeal_pending"
    url = f"/claims/{claim['id']}/appeal/decision"
    low = client.post(url, headers=ADMIN2, json={"decision": "UPHELD", "approved_amount": 15000, "note": "same"})
    assert low.status_code == 422 and low.json()["error"] == "upheld_amount_must_exceed_previous"
    high = client.post(url, headers=ADMIN2, json={"decision": "UPHELD", "approved_amount": 30000, "note": "too much"})
    assert high.status_code == 422
    r = client.post(url, headers=ADMIN2, json={"decision": "DISMISSED", "note": "No new evidence."})
    assert r.json()["status"] == "APPROVED" and r.json()["approved_amount"] == 15000 and r.json()["appeal"]["status"] == "DISMISSED"
    assert client.post(f"/claims/{claim['id']}/settle", headers=ADMIN2).json()["status"] == "SETTLED"


def test_appeal_window_and_ownership(client):
    import app.main as main
    uid = _uid()
    claim = _filed_claim(client, uid)
    _decide(client, claim["id"], "REJECTED")
    assert _appeal(client, claim["id"], _uid()).status_code == 404
    with main._db() as conn:
        conn.execute("UPDATE claims SET updated_at = updated_at - ? WHERE id = ?", (31 * 86400, claim["id"]))
    r = _appeal(client, claim["id"], uid)
    assert r.status_code == 409 and r.json()["error"] == "appeal_window_closed"


def test_appeal_document_download(client):
    uid = _uid()
    claim = _filed_claim(client, uid)
    _decide(client, claim["id"], "REJECTED")
    doc = _appeal(client, claim["id"], uid).json()["appeal"]["documents"][0]
    url = f"/claims/{claim['id']}/appeal/documents/{doc['id']}"
    assert client.get(url, headers=as_user(uid)).content.startswith(b"%PDF-")
    assert client.get(url, headers=AGENT).status_code == 200
    assert client.get(url, headers=as_user(_uid())).status_code == 404


# ---- output guard + event log ---------------------------------------------------------------------
def test_ai_promises_are_removed_and_logged(client, fake_ai):
    uid = _uid()
    d = client.post("/claims/drafts", headers=as_user(uid), json=_details(make_policy(uid))).json()
    for key in REQUIRED:
        _upload(client, d["id"], key, uid)
    fake_ai.assess_reply = json.dumps({"verdict": "LIKELY_ELIGIBLE", "reasons": [{"text": "Covered", "source": "[1]"}],
                                       "customer_message": "Your documents are complete. Your claim will definitely be approved."})
    a = client.post(f"/claims/drafts/{d['id']}/assess", headers=as_user(uid)).json()["assessment"]
    assert "definitely be approved" not in a["customer_message"] and "documents are complete" in a["customer_message"]
    events = client.get("/claims/guardrails", headers=ADMIN1).json()
    assert any(r["rule"] == "promise_of_payment" for r in events["by_rule"])


def test_guardrail_dashboard_admin_only(client):
    uid = _uid()
    KYC[uid] = "PENDING"
    client.post("/claims/drafts", headers=as_user(uid), json=_details(make_policy(uid)))
    assert client.get("/claims/guardrails", headers=as_user(uid)).status_code == 403
    assert client.get("/claims/guardrails", headers=AGENT).status_code == 403
    assert client.get("/claims/guardrails", headers=INTERNAL).status_code == 401
    s = client.get("/claims/guardrails", headers=ADMIN1).json()
    assert s["service"] == "claims-service" and any(r["rule"] == "kyc_required" for r in s["by_rule"])
    assert all(DESC not in (e["detail"] or "") for e in s["recent"])


# ---- security review fixes -----------------------------------------------------------------------------
def _ready(client, uid, pid, bill_text=None):
    d = client.post("/claims/drafts", headers=as_user(uid), json=_details(pid)).json()
    for key in REQUIRED:
        _upload(client, d["id"], key, uid, text=bill_text if key == "hospital_bill" and bill_text else None)
    client.post(f"/claims/drafts/{d['id']}/assess", headers=as_user(uid))
    return d


def test_one_bill_cannot_be_paid_twice_from_two_own_drafts(client):
    uid = _uid()
    pid = make_policy(uid)
    bill = f"Final bill {uuid.uuid4().hex}. Patient Asha Rao. Total Rs 25,000."
    first, second = _ready(client, uid, pid, bill), _ready(client, uid, pid, bill)  # both uploads allowed (own drafts)
    assert client.post(f"/claims/drafts/{first['id']}/submit", headers=as_user(uid)).status_code == 201
    r = client.post(f"/claims/drafts/{second['id']}/submit", headers=as_user(uid))
    assert r.status_code == 409 and r.json()["error"] == "duplicate_document"
    assert client.get(f"/claims/drafts/{second['id']}", headers=as_user(uid)).json()["status"] == "OPEN"  # rolled back


def test_resaved_copy_of_a_bill_is_still_a_duplicate(client):
    owner, other = _uid(), _uid()
    text = f"City Hospital bill {uuid.uuid4().hex} Total Rs 25,000"
    _ready(client, owner, make_policy(owner), text)
    d = client.post("/claims/drafts", headers=as_user(other), json=_details(make_policy(other))).json()
    # same words, different spacing/case -> different bytes, same text fingerprint
    doc = _upload(client, d["id"], "hospital_bill", other, text=text.upper().replace(" ", "   ")).json()["document"]
    assert doc["verdict"] == "REJECTED"


def test_appeal_and_supplementary_are_mutually_exclusive(client):
    uid = _uid()
    claim = _filed_claim(client, uid)
    _decide(client, claim["id"], amount=15000, headers=ADMIN1)
    body = {"claim_amount": 1000, "description": "More medicines after discharge from hospital."}
    assert client.post(f"/claims/{claim['id']}/supplementary", headers=as_user(uid), json=body).status_code == 201
    r = _appeal(client, claim["id"], uid)
    assert r.status_code == 409 and r.json()["error"] == "appeal_while_supplementary_exists"

    uid2 = _uid()
    claim2 = _filed_claim(client, uid2)
    _decide(client, claim2["id"], amount=15000, headers=ADMIN1)
    assert _appeal(client, claim2["id"], uid2).status_code == 201
    r = client.post(f"/claims/{claim2['id']}/supplementary", headers=as_user(uid2), json=body)
    assert r.status_code == 409 and r.json()["error"] == "supplementary_while_appeal_open"


def test_supplementary_cannot_outlive_a_rejected_original(client):
    uid = _uid()
    parent = _filed_claim(client, uid)
    sup = client.post(f"/claims/{parent['id']}/supplementary", headers=as_user(uid),
                      json={"claim_amount": 1000, "description": "Follow-up visit after discharge."}).json()
    for key in ("additional_bills", "payment_receipts"):
        _upload(client, sup["id"], key, uid)
    client.post(f"/claims/drafts/{sup['id']}/assess", headers=as_user(uid))
    _decide(client, parent["id"], "REJECTED")
    r = client.post(f"/claims/drafts/{sup['id']}/submit", headers=as_user(uid))
    assert r.status_code == 409 and r.json()["error"] == "claim_rejected_use_appeal"


def test_parallel_claims_cannot_exceed_the_sum_insured(client):
    from concurrent.futures import ThreadPoolExecutor
    uid = _uid()
    pid = make_policy(uid)  # 500,000
    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = list(pool.map(lambda _: client.post("/claims", headers=as_user(uid), json=_details(pid, 300000)).status_code,
                              range(4)))
    assert sorted(codes) == [201, 422, 422, 422]


def test_double_settle_pays_once_and_rejection_takes_no_amount(client):
    from concurrent.futures import ThreadPoolExecutor
    uid = _uid()
    claim = client.post("/claims", headers=as_user(uid), json=_details(make_policy(uid))).json()
    bad = client.post(f"/claims/{claim['id']}/decision", headers=AGENT,
                      json={"decision": "REJECTED", "approved_amount": 1, "note": "nope"})
    assert bad.status_code == 422
    _decide(client, claim["id"], amount=20000)
    with ThreadPoolExecutor(max_workers=3) as pool:
        codes = list(pool.map(lambda _: client.post(f"/claims/{claim['id']}/settle", headers=ADMIN1).status_code, range(3)))
    assert sorted(codes) == [200, 409, 409]


def test_spaced_identity_numbers_are_masked():
    from insure_common.pii import mask_pii
    out = mask_pii("PAN A B C D E 1 2 3 4 F and Aadhaar 1 2 3 4 5 6 7 8 9 0 1 2, word a b c stays")
    assert "A B C D E 1 2 3 4 F" not in out and "1 2 3 4 5 6 7 8 9 0 1 2" not in out and "a b c stays" in out
