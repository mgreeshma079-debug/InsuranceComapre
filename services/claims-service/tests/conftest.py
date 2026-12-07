import json
import os
import tempfile
import uuid
from datetime import date, timedelta

import pytest

_tmp = tempfile.mkdtemp(prefix="claims-test-")
os.environ.update({
    "INTERNAL_SERVICE_TOKEN": "test-internal-token",
    "DB_PATH": os.path.join(_tmp, "claims.sqlite"),
    "LOG_SILENT": "1",
    "NOTIFICATION_URL": "http://127.0.0.1:9",
})

from fastapi.testclient import TestClient  # noqa: E402

import app.main as main  # noqa: E402
from app import assistant  # noqa: E402

INTERNAL = {"x-internal-token": "test-internal-token"}
POLICIES: dict[str, dict] = {}
KYC: dict[str, str] = {}  # user id -> kyc_status; default VERIFIED


def as_user(uid="u1", role="customer"):
    return {**INTERNAL, "x-user-id": uid, "x-user-role": role}


def make_policy(owner="u1", status="ACTIVE", started_days_ago=200, category="health") -> str:
    pid = str(uuid.uuid4())
    start = date.today() - timedelta(days=started_days_ago)
    POLICIES[pid] = {"id": pid, "policy_number": "IC-TEST", "user_id": owner, "status": status, "sum_insured": 500000,
                     "start_date": start.isoformat(), "end_date": (start + timedelta(days=364)).isoformat(),
                     "category": category, "plan_id": "hlt-cedar-max", "plan_name": "Max Shield", "insurer": "Cedar Assurance"}
    return pid


def make_pdf(text: str) -> bytes:
    """Minimal valid one-page PDF with real text (Helvetica), so pypdf can extract it."""
    esc = lambda s: s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")  # noqa: E731
    content = "BT /F1 11 Tf 50 780 Td 14 TL " + " ".join(f"({esc(line)}) Tj T*" for line in text.split("\n")) + " ET"
    objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
    ]
    out, offsets = b"%PDF-1.4\n", []
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{obj}\nendobj\n".encode("latin-1")
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


class FakeAI:
    """Stand-in for Azure AI Foundry. Replies are JSON strings; tests override doc_reply / assess_reply."""
    chat_model = "test-chat"

    def __init__(self):
        self.calls: list[list[dict]] = []
        self.reset()

    def reset(self):
        self.doc_reply = json.dumps({"detected_type": "hospital document", "matches_expected": True, "legible": True,
                                     "names": ["Asha Rao"], "dates": [], "amounts": [25000], "facts": ["admitted 3 nights"],
                                     "issues": [], "verdict": "ACCEPTED", "summary": "Looks right."})
        self.assess_reply = json.dumps({"verdict": "LIKELY_ELIGIBLE", "confidence": "high",
                                        "reasons": [{"text": "Hospitalisation is covered", "source": "[1]"}],
                                        "missing": [], "customer_message": "Your documents look complete.",
                                        "agent_notes": "Verify the hospital registration."})

        self.appeal_reply = json.dumps({"recommendation": "UPHOLD", "reasons": ["The new bill covers the disputed item."],
                                        "new_evidence": "An itemised bill for the disputed item.",
                                        "agent_notes": "Check the bill date."})

    def chat(self, messages, max_tokens=700, json_mode=False):
        self.calls.append(messages)
        content = messages[-1]["content"]
        if "uploaded document text" in content:
            reply = self.doc_reply
        elif "ORIGINAL DECISION" in content:
            reply = self.appeal_reply
        else:
            reply = self.assess_reply
        return {"text": reply, "usage": {}, "model": self.chat_model}


CLAUSES = [{"ref": "1", "title": "Max Shield - Policy Wording", "section": "Section 1: What is covered",
            "text": "In-patient hospitalisation is covered up to the sum insured."}]


@pytest.fixture(scope="session")
def fake_ai():
    return FakeAI()


@pytest.fixture(scope="session")
def client(fake_ai):
    def fake_fetch(policy_id, user, request_id):
        p = POLICIES.get(policy_id)
        if p is None or (p["user_id"] != user.id and user.role == "customer"):
            raise main.HttpError(404, "policy_not_found")
        return p

    main.fetch_policy = fake_fetch
    main.fetch_clauses = lambda draft, request_id: CLAUSES
    main.MAX_OPEN_DRAFTS = 1000  # tests share customers; the cap has its own test
    main.fetch_kyc_status = lambda user, request_id: KYC.get(user.id, "VERIFIED")
    assistant._client = lambda: fake_ai
    with TestClient(main.app) as c:
        yield c


@pytest.fixture(autouse=True)
def _reset_ai(fake_ai):
    fake_ai.reset()
