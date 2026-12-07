import os
import tempfile
import time
import uuid

import pytest

_tmp = tempfile.mkdtemp(prefix="policy-test-")
os.environ.update({
    "INTERNAL_SERVICE_TOKEN": "test-internal-token",
    "DB_PATH": os.path.join(_tmp, "policy.sqlite"),
    "LOG_SILENT": "1",
    "NOTIFICATION_URL": "http://127.0.0.1:9",
})

from fastapi.testclient import TestClient  # noqa: E402

import app.main as main  # noqa: E402

INTERNAL = {"x-internal-token": "test-internal-token"}


def as_user(uid="u1", role="customer"):
    return {**INTERNAL, "x-user-id": uid, "x-user-role": role}


QUOTES: dict[str, dict] = {}
KYC: dict[str, str] = {}  # user id -> kyc_status; default VERIFIED


def make_quote(expired=False, category="health", details=None) -> str:
    qid = str(uuid.uuid4())
    QUOTES[qid] = {
        "quote_id": qid, "plan_id": "p-h1", "insurer": "Acme", "plan_name": "Care", "category": category,
        "sum_insured": 500000, "total_premium": 12345.67, "details": details or {"age": 30},
        "expired": expired, "expires_at": int(time.time()) + (-10 if expired else 1000),
    }
    return qid


@pytest.fixture(scope="session")
def client():
    def fake_fetch(quote_id, user, request_id):
        if quote_id not in QUOTES:
            raise main.HttpError(404, "quote_not_found")
        return QUOTES[quote_id]

    main.fetch_quote = fake_fetch
    main.fetch_kyc_status = lambda user, request_id: KYC.get(user.id, "VERIFIED")
    with TestClient(main.app) as c:
        yield c
