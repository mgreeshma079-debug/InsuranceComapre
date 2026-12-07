"""rag-service: retrieval-augmented answers over insurer documents, powered by Azure AI Foundry.

Owns: documents, chunks (+ FTS5 keyword index + embedding vectors), ask audit log, answer feedback.
Personal data is never indexed: a customer's own policy is fetched live from policy-service AS that customer,
so policy-service keeps enforcing ownership.
"""
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from insure_common import CurrentUser, HttpError, call_service, create_app, internal_auth, log, require_roles, require_user
from insure_common.guardrails import summary as guardrail_summary

from . import pipeline, store
from .azure_ai import AzureConfig
from .text import parse_front_matter

SERVICE = "rag-service"
POLICY_URL = os.getenv("POLICY_URL", "http://127.0.0.1:8003")
CORPUS_DIR = Path(__file__).resolve().parent.parent / "corpus"
ID_PATTERN = r"^[a-z0-9-]{3,64}$"
CATEGORY = Literal["health", "life", "motor", "travel"]

app = create_app(SERVICE)


class AskIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str = Field(min_length=3, max_length=1000)
    plan_id: Optional[str] = Field(default=None, pattern=ID_PATTERN)
    category: Optional[CATEGORY] = None
    policy_id: Optional[str] = Field(default=None, min_length=36, max_length=36)


class DocumentIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=3, max_length=200)
    doc_type: Literal["policy_wording", "brochure", "faq", "claims_guide", "regulation", "sop"]
    category: Optional[CATEGORY] = None
    plan_id: Optional[str] = Field(default=None, pattern=ID_PATTERN)
    insurer: Optional[str] = Field(default=None, max_length=100)
    visibility: Literal["public", "internal"] = "public"
    text: str = Field(min_length=50, max_length=300_000)


class RetrieveIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    query: str = Field(min_length=3, max_length=2000)
    plan_id: Optional[str] = Field(default=None, pattern=ID_PATTERN)
    category: Optional[CATEGORY] = None
    top: int = Field(default=5, ge=1, le=8)


class FeedbackIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    ask_id: str = Field(min_length=36, max_length=36)
    helpful: bool
    comment: Optional[str] = Field(default=None, max_length=1000)


def fetch_policy(policy_id: str, user: CurrentUser, request_id: str) -> dict:
    # Called WITH the end-user identity, so policy-service enforces ownership (404 for someone else's policy).
    return call_service(POLICY_URL, f"/policies/{policy_id}", user=user, request_id=request_id)


# ---- ask ----------------------------------------------------------------------------------------
@app.post("/ask")
def ask(body: AskIn, request: Request, user: Optional[CurrentUser] = Depends(internal_auth)):
    policy = None
    if body.policy_id:
        if user is None:
            raise HttpError(401, "login_required")
        policy = fetch_policy(body.policy_id, user, request.state.request_id)
    return pipeline.answer(body.question, user, plan_id=body.plan_id, category=body.category, policy=policy)


@app.post("/retrieve")
def retrieve(body: RetrieveIn, _svc: CurrentUser = Depends(require_roles("service"))):
    """Internal only (service role): public policy clauses for claims-service's eligibility check. Not routed by the gateway
    for browsers, because the gateway only forwards customer/agent/admin roles."""
    return {"items": pipeline.retrieve(body.query, plan_id=body.plan_id, category=body.category, top=body.top)}


@app.post("/feedback", status_code=201)
def feedback(body: FeedbackIn, user: Optional[CurrentUser] = Depends(internal_auth)):
    with store.connect() as conn:
        row = conn.execute("SELECT user_id FROM ask_audit WHERE id = ?", (body.ask_id,)).fetchone()
        # Only the person who asked (or an anonymous asker, for anonymous questions) can rate an answer.
        if row is None or row["user_id"] != (user.id if user else None):
            raise HttpError(404, "answer_not_found")
        conn.execute("INSERT INTO feedback (id, ask_id, user_id, helpful, comment, created_at) VALUES (?,?,?,?,?,?)",
                     (str(uuid.uuid4()), body.ask_id, user.id if user else None, int(body.helpful), body.comment,
                      int(time.time())))
    return {"ok": True}


# ---- knowledge base admin -----------------------------------------------------------------------
@app.get("/documents")
def list_documents(_staff: CurrentUser = Depends(require_roles("agent", "admin"))):
    with store.connect() as conn:
        rows = conn.execute(
            """SELECT id, title, doc_type, category, plan_id, insurer, visibility, version, chunk_count, embed_model, source,
               created_at FROM documents WHERE status = 'active' ORDER BY category, title""").fetchall()
    return {"items": [dict(r) for r in rows]}


@app.post("/documents", status_code=201)
def add_document(body: DocumentIn, admin: CurrentUser = Depends(require_roles("admin"))):
    meta = body.model_dump(exclude={"text"})
    return pipeline.ingest(meta, body.text, created_by=admin.id)


@app.delete("/documents/{doc_id}")
def delete_document(doc_id: str, admin: CurrentUser = Depends(require_roles("admin"))):
    with store.connect() as conn:
        if not store.delete_document(conn, doc_id):
            raise HttpError(404, "document_not_found")
    log(SERVICE, "info", "document deleted", docId=doc_id, by=admin.id)
    return {"ok": True}


def seed_corpus(created_by: str) -> dict:
    added, skipped = 0, 0
    for path in sorted(CORPUS_DIR.glob("*.md")):
        meta, text = parse_front_matter(path.read_text(encoding="utf-8"))
        doc = DocumentIn(text=text, **{k: v for k, v in meta.items() if k in DocumentIn.model_fields})
        result = pipeline.ingest(doc.model_dump(exclude={"text"}), doc.text, created_by=created_by, source=f"corpus/{path.name}")
        if result["duplicate"]:
            skipped += 1
        else:
            added += 1
    return {"added": added, "unchanged": skipped}


@app.post("/documents/seed")
def seed(admin: CurrentUser = Depends(require_roles("admin"))):
    """Load the bundled sample wordings (idempotent: unchanged files are skipped)."""
    return seed_corpus(admin.id)


@app.get("/guardrails")
def guardrails(_admin: CurrentUser = Depends(require_roles("admin"))):
    """Guardrail hits (off-topic, injection, ungrounded answers, removed amounts, output safety) for the admin dashboard."""
    with store.connect() as conn:
        return guardrail_summary(conn, SERVICE)


@app.get("/status")
def status(_user: CurrentUser = Depends(require_user)):
    cfg = AzureConfig.from_env()
    with store.connect() as conn:
        docs = conn.execute("SELECT COUNT(*) FROM documents WHERE status = 'active'").fetchone()[0]
        chunks = conn.execute("SELECT COUNT(*) FROM chunks WHERE active = 1").fetchone()[0]
    out = {"configured": cfg.configured, "documents": docs, "chunks": chunks}
    if _user.role in ("admin", "agent"):
        out.update(missing=cfg.missing(), api_style=cfg.style, chat_deployment=cfg.chat_deployment or None,
                   embed_deployment=cfg.embed_deployment or None)
    return out


# ---- startup: auto-load the sample corpus once so the assistant works out of the box ---------------
def _auto_seed() -> None:
    try:
        with store.connect() as conn:
            if conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0] > 0:
                return
        log(SERVICE, "info", "seeding sample corpus")
        log(SERVICE, "info", "sample corpus seeded", **seed_corpus("system"))
    except HttpError as exc:
        log(SERVICE, "warn", "auto-seed skipped", reason=exc.code, details=exc.details)
    except Exception as exc:  # never crash the service because of seeding
        log(SERVICE, "error", "auto-seed failed", type=type(exc).__name__)


def _startup() -> None:
    cfg = AzureConfig.from_env()
    if not cfg.configured:
        # Names only, never values: tells the operator which .env entries are absent or empty.
        log(SERVICE, "warn", "azure ai not configured", missing=cfg.missing())
        return
    log(SERVICE, "info", "azure ai configured", apiStyle=cfg.style, chatDeployment=cfg.chat_deployment,
        embedDeployment=cfg.embed_deployment)
    if os.getenv("RAG_AUTO_SEED", "true").lower() == "true":
        threading.Thread(target=_auto_seed, daemon=True).start()


app.router.add_event_handler("startup", _startup)
