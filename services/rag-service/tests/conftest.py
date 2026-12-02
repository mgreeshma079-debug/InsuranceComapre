import hashlib
import math
import os
import re
import tempfile
import uuid

import pytest

_tmp = tempfile.mkdtemp(prefix="rag-test-")
os.environ.update({
    "INTERNAL_SERVICE_TOKEN": "test-internal-token",
    "DB_PATH": os.path.join(_tmp, "rag.sqlite"),
    "LOG_SILENT": "1",
    "RAG_AUTO_SEED": "false",
    # Dummy, non-secret values: the fake client below replaces every network call.
    "AZURE_AI_ENDPOINT": "https://example.invalid",
    "AZURE_AI_API_KEY": "dummy-test-key",
    "AZURE_AI_CHAT_DEPLOYMENT": "test-chat",
    "AZURE_AI_EMBED_DEPLOYMENT": "test-embed",
})

from fastapi.testclient import TestClient  # noqa: E402

import app.main as main  # noqa: E402
from app import pipeline  # noqa: E402

INTERNAL = {"x-internal-token": "test-internal-token"}
POLICIES: dict[str, dict] = {}
_WORD = re.compile(r"[a-z]{3,}")


def as_user(uid="u1", role="customer"):
    return {**INTERNAL, "x-user-id": uid, "x-user-role": role}


def make_policy(owner="u1", plan_id="hlt-aegis-secure", category="health") -> str:
    pid = str(uuid.uuid4())
    POLICIES[pid] = {"id": pid, "user_id": owner, "policy_number": "IC-TEST-1", "insurer": "Aegis General",
                     "plan_name": "Secure Health", "plan_id": plan_id, "category": category, "status": "ACTIVE",
                     "sum_insured": 500000, "premium": 12345.0, "start_date": "2026-01-01", "end_date": "2026-12-31"}
    return pid


class FakeAI:
    """Deterministic stand-in for Azure AI Foundry: hashed bag-of-words embeddings and a chat that cites source [1]."""
    chat_model = "test-chat"
    embed_model = "test-embed"

    def __init__(self):
        self.calls: list[list[dict]] = []
        self.reply: str | None = None

    def embed(self, texts):
        out = []
        for t in texts:
            v = [0.0] * 64
            for w in _WORD.findall(t.lower()):
                v[int(hashlib.md5(w.encode()).hexdigest(), 16) % 64] += 1.0
            n = math.sqrt(sum(x * x for x in v)) or 1.0
            out.append([x / n for x in v])
        return out

    def chat(self, messages, max_tokens=700):
        self.calls.append(messages)
        if self.reply is not None:
            return {"text": self.reply, "usage": {}, "model": self.chat_model}
        user_msg = messages[-1]["content"]
        m = re.search(r"\n\[1\] [^\n]*\n([^\n]+)", user_msg)
        first = m.group(1) if m else "See policy."
        return {"text": f"{first} [1]", "usage": {"prompt_tokens": 10, "completion_tokens": 5}, "model": self.chat_model}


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
    pipeline._client = lambda: fake_ai
    with TestClient(main.app) as c:
        seeded = c.post("/documents/seed", headers=as_user("admin1", "admin"))
        assert seeded.status_code == 200, seeded.text
        yield c


@pytest.fixture(autouse=True)
def _reset_reply(fake_ai):
    fake_ai.reply = None
    yield
    fake_ai.reply = None
