import os
import tempfile

import pytest

_tmp = tempfile.mkdtemp(prefix="quote-test-")
os.environ.update({
    "INTERNAL_SERVICE_TOKEN": "test-internal-token",
    "DB_PATH": os.path.join(_tmp, "quote.sqlite"),
    "LOG_SILENT": "1",
})

from fastapi.testclient import TestClient  # noqa: E402

import app.main as main  # noqa: E402

INTERNAL = {"x-internal-token": "test-internal-token"}

PLANS = {
    "health": [
        {"id": "p-h1", "insurer": "Acme Health", "name": "Care Basic", "base_rate": 900, "max_sum_insured": 1_000_000, "max_entry_age": 65, "features": ["Cashless"]},
        {"id": "p-h2", "insurer": "Zen Health", "name": "Zen Supreme", "base_rate": 1100, "max_sum_insured": 10_000_000, "max_entry_age": 80, "features": []},
    ],
    "motor": [{"id": "p-m1", "insurer": "RoadSafe", "name": "Comprehensive", "base_rate": 2.5, "features": []}],
}


@pytest.fixture(scope="session")
def client():
    main._fetch_plans = lambda category, _rid: PLANS.get(category, [])
    with TestClient(main.app) as c:
        yield c
