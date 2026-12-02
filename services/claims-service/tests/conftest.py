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

INTERNAL = {"x-internal-token": "test-internal-token"}
POLICIES: dict[str, dict] = {}


def as_user(uid="u1", role="customer"):
    return {**INTERNAL, "x-user-id": uid, "x-user-role": role}


def make_policy(owner="u1", status="ACTIVE", started_days_ago=200) -> str:
    pid = str(uuid.uuid4())
    start = date.today() - timedelta(days=started_days_ago)
    POLICIES[pid] = {"id": pid, "policy_number": "IC-TEST", "user_id": owner, "status": status, "sum_insured": 500000,
                     "start_date": start.isoformat(), "end_date": (start + timedelta(days=364)).isoformat()}
    return pid


@pytest.fixture(scope="session")
def client():
    def fake_fetch(policy_id, user, request_id):
        p = POLICIES.get(policy_id)
        if p is None or (p["user_id"] != user.id and user.role == "customer"):
            raise main.HttpError(404, "policy_not_found")
        return p

    main.fetch_policy = fake_fetch
    with TestClient(main.app) as c:
        yield c
