import os
import tempfile

import pytest

_tmp = tempfile.mkdtemp(prefix="auth-test-")
os.environ.update({
    "INTERNAL_SERVICE_TOKEN": "test-internal-token",
    "DB_PATH": os.path.join(_tmp, "auth.sqlite"),
    "JWT_KEY_DIR": os.path.join(_tmp, "keys"),
    "LOG_SILENT": "1",
    "ADMIN_EMAIL": "admin@test.local",
    "ADMIN_PASSWORD": "AdminPass123",
    "NOTIFICATION_URL": "http://127.0.0.1:9",  # nothing listens - notify() is best-effort
})

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

INTERNAL = {"x-internal-token": "test-internal-token"}


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c
