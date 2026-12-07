"""claims-service: FNOL (first notice of loss), AI document checks, fraud triage, agent decision, settlement.

Two ways to file a claim:
- POST /claims                   direct filing (API / legacy form)
- the AI-guided flow, started from the chat assistant:
  POST /claims/drafts            claim details -> required-document checklist
  POST /claims/drafts/{id}/documents   upload each PDF; the AI checks it against the claim
  POST /claims/drafts/{id}/assess      AI pre-assessment grounded in the policy wording
  POST /claims/drafts/{id}/submit      becomes a normal claim (SUBMITTED / FLAGGED) for an agent to decide
More money later:
  POST /claims/{id}/supplementary      extra bills for the same incident -> a linked draft (same document flow)
  POST /claims/{id}/appeal             appeal a rejection / partial approval; an admin (not the original reviewer) decides
The AI recommends; a person approves or rejects every claim and appeal.
Guardrails: verified KYC to file, remaining-cover limit, duplicate-file detection, output safety on AI text, and an
event log (GET /claims/guardrails, admin).
"""
import json
import os
import sqlite3
import time
import uuid
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from insure_common import (SERVICE_IDENTITY, CurrentUser, HttpError, call_service, create_app, db, is_staff, kyc, log,
                           notify, require_roles, require_user)
from insure_common.guardrails import GUARDRAIL_SCHEMA, record_event
from insure_common.guardrails import summary as guardrail_summary

from . import assistant, documents
from .checklist import DOCS, SUPPLEMENTARY, checklist_for, claim_types_for
from .fraud import fraud_score

SERVICE = "claims-service"
DB = db.db_path(str(Path(__file__).resolve().parent.parent))
POLICY_URL = os.getenv("POLICY_URL", "http://127.0.0.1:8003")
RAG_URL = os.getenv("RAG_URL", "http://127.0.0.1:8005")
FLAG_THRESHOLD = 0.6
CLAIM_BY_ID = "SELECT * FROM claims WHERE id = ?"
DRAFT_BY_ID = "SELECT * FROM claim_drafts WHERE id = ?"
MAX_OPEN_DRAFTS = 10
MAX_UPLOADS_PER_DRAFT = 25
MAX_ASSESSMENTS_PER_DRAFT = 10
MAX_SUPPLEMENTARY_PER_CLAIM = 3
APPEAL_WINDOW_DAYS = 30
DRAFT_TTL_SECONDS = 7 * 24 * 3600

SCHEMA = """
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  claim_number TEXT NOT NULL UNIQUE,
  policy_id TEXT NOT NULL,
  policy_number TEXT NOT NULL,
  user_id TEXT NOT NULL,
  claim_type TEXT NOT NULL,
  incident_date TEXT NOT NULL,
  claim_amount REAL NOT NULL,
  approved_amount REAL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SUBMITTED','FLAGGED','APPROVED','REJECTED','SETTLED')),
  fraud_score REAL NOT NULL,
  fraud_reasons TEXT NOT NULL,
  reviewer_id TEXT,
  reviewer_note TEXT,
  parent_claim_id TEXT,
  kind TEXT NOT NULL DEFAULT 'ORIGINAL',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_claims_user ON claims(user_id);
CREATE INDEX IF NOT EXISTS idx_claims_policy ON claims(policy_id);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
CREATE TABLE IF NOT EXISTS claim_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  policy_number TEXT NOT NULL,
  plan_id TEXT,
  plan_name TEXT,
  category TEXT NOT NULL,
  claim_type TEXT NOT NULL,
  incident_date TEXT NOT NULL,
  claim_amount REAL NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','SUBMITTED')),
  uploads INTEGER NOT NULL DEFAULT 0,
  assessments INTEGER NOT NULL DEFAULT 0,
  docs_version INTEGER NOT NULL DEFAULT 0,
  verdict TEXT,
  assessment TEXT,
  claim_id TEXT UNIQUE,
  parent_claim_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_drafts_user ON claim_drafts(user_id, status);
CREATE TABLE IF NOT EXISTS claim_documents (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES claim_drafts(id),
  doc_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  pages INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  text_hash TEXT,
  content BLOB NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('ACCEPTED','NEEDS_REVIEW','REJECTED')),
  analysis TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (draft_id, doc_key)
);
CREATE INDEX IF NOT EXISTS idx_documents_hash ON claim_documents(sha256);
CREATE TABLE IF NOT EXISTS claim_appeals (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL UNIQUE REFERENCES claims(id),
  user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','UPHELD','DISMISSED')),
  prior_status TEXT NOT NULL,
  prior_amount REAL,
  ai_review TEXT,
  reviewer_id TEXT,
  reviewer_note TEXT,
  decided_amount REAL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE TABLE IF NOT EXISTS appeal_documents (
  id TEXT PRIMARY KEY,
  appeal_id TEXT NOT NULL REFERENCES claim_appeals(id),
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  pages INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  text_hash TEXT,
  content BLOB NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('ACCEPTED','NEEDS_REVIEW','REJECTED')),
  analysis TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
""" + GUARDRAIL_SCHEMA

app = create_app(SERVICE)
_migrated: set[str] = set()
# Columns added after the first release: (table, column, definition). Applied once per DB file.
_MIGRATIONS = [
    ("claim_drafts", "assessments", "INTEGER NOT NULL DEFAULT 0"),
    ("claim_drafts", "docs_version", "INTEGER NOT NULL DEFAULT 0"),
    ("claim_drafts", "parent_claim_id", "TEXT"),
    ("claims", "parent_claim_id", "TEXT"),
    ("claims", "kind", "TEXT NOT NULL DEFAULT 'ORIGINAL'"),
    ("claim_documents", "text_hash", "TEXT"),
    ("appeal_documents", "text_hash", "TEXT"),
]


@contextmanager
def _db():
    """db.connect plus a one-time column migration for databases created before a column existed."""
    with db.connect(DB, SCHEMA) as conn:
        if DB not in _migrated:
            for table, col, definition in _MIGRATIONS:
                if col not in {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {definition}")
            _migrated.add(DB)
        yield conn


def guardrail(rule: str, *, severity: str = "warn", user: Optional[CurrentUser] = None, ref: Optional[str] = None,
              detail: str = "") -> None:
    """Records a guardrail hit in its own transaction (so it survives the request failing afterwards).
    Call it only when the current request holds no open write transaction."""
    with _db() as conn:
        record_event(conn, SERVICE, rule, severity=severity, user_id=user.id if user else None, ref=ref, detail=detail)


class GuardBlock(HttpError):
    """A blocking guardrail (error code = rule name). Safe to raise inside a DB transaction: the handler below logs the
    event in its own transaction after the request's transaction has rolled back."""

    def __init__(self, rule: str, status: int, user: Optional[CurrentUser], details: Optional[dict] = None,
                 ref: Optional[str] = None):
        super().__init__(status, rule, details)
        self.user, self.ref = user, ref


@app.exception_handler(GuardBlock)
async def _guard_block_handler(_request: Request, exc: GuardBlock):
    guardrail(exc.code, severity="block", user=exc.user, ref=exc.ref)
    body = {"error": exc.code}
    if exc.details is not None:
        body["details"] = exc.details
    return JSONResponse(status_code=exc.status, content=body)


def blocked(rule: str, status: int, user: Optional[CurrentUser], details: Optional[dict] = None,
            ref: Optional[str] = None) -> GuardBlock:
    return GuardBlock(rule, status, user, details, ref)


def begin_write(conn) -> None:
    """Takes SQLite's write lock now, so checks and writes in this transaction see no concurrent writer."""
    conn.execute("BEGIN IMMEDIATE")


def purge_expired_drafts() -> int:
    """Deletes unfinished drafts (and their uploaded PDFs) inactive for longer than DRAFT_TTL_SECONDS, for all users."""
    cutoff = int(time.time()) - DRAFT_TTL_SECONDS
    with _db() as conn:
        ids = [r[0] for r in conn.execute("SELECT id FROM claim_drafts WHERE status = 'OPEN' AND updated_at < ?", (cutoff,))]
        for sid in ids:
            conn.execute("DELETE FROM claim_documents WHERE draft_id = ?", (sid,))
            conn.execute("DELETE FROM claim_drafts WHERE id = ?", (sid,))
    if ids:
        log(SERVICE, "info", "expired claim drafts purged", count=len(ids))
    return len(ids)


app.router.add_event_handler("startup", purge_expired_drafts)

CLAIM_TYPE = Literal["hospitalisation", "accident", "theft", "death", "trip_cancellation", "medical_emergency", "other"]


class ClaimIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    policy_id: str = Field(min_length=36, max_length=36)
    claim_type: CLAIM_TYPE
    incident_date: date
    claim_amount: float = Field(gt=0, le=100_000_000)
    description: str = Field(min_length=10, max_length=2000)


class DecisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    decision: Literal["APPROVED", "REJECTED"]
    approved_amount: Optional[float] = Field(default=None, gt=0)
    note: str = Field(min_length=3, max_length=1000)

    @model_validator(mode="after")
    def amount_for_approval(self):
        if self.decision == "APPROVED" and self.approved_amount is None:
            raise ValueError("approved_amount required when approving")
        if self.decision == "REJECTED" and self.approved_amount is not None:
            raise ValueError("approved_amount must be empty when rejecting")
        return self


class DocumentUploadIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    doc_key: str = Field(pattern=r"^[a-z_]{2,40}$")
    filename: str = Field(min_length=1, max_length=200)
    # base64 of at most CLAIM_DOC_MAX_MB; the decoded size is checked again in documents.decode_pdf
    content_base64: str = Field(min_length=8, max_length=(documents.MAX_BYTES * 4) // 3 + 8)


class SupplementaryIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    claim_amount: float = Field(gt=0, le=100_000_000)
    description: str = Field(min_length=10, max_length=2000)


class AppealDocIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    filename: str = Field(min_length=1, max_length=200)
    content_base64: str = Field(min_length=8, max_length=(documents.MAX_BYTES * 4) // 3 + 8)


class AppealIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    reason: str = Field(min_length=20, max_length=2000)
    documents: list[AppealDocIn] = Field(default_factory=list, max_length=2)


class AppealDecisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    decision: Literal["UPHELD", "DISMISSED"]
    approved_amount: Optional[float] = Field(default=None, gt=0)
    note: str = Field(min_length=3, max_length=1000)

    @model_validator(mode="after")
    def amount_when_upheld(self):
        if self.decision == "UPHELD" and self.approved_amount is None:
            raise ValueError("approved_amount required when upholding")
        return self


def _out(row) -> dict:
    c = dict(row)
    c["fraud_reasons"] = json.loads(c["fraud_reasons"])
    return c


def _public(row, user: CurrentUser) -> dict:
    c = _out(row)
    if not is_staff(user):  # customers do not see the fraud model internals
        c.pop("fraud_score")
        c.pop("fraud_reasons")
    return c


def fetch_policy(policy_id: str, user: CurrentUser, request_id: str) -> dict:
    # Called WITH the end-user identity, so policy-service enforces ownership for us.
    return call_service(POLICY_URL, f"/policies/{policy_id}", user=user, request_id=request_id)


def fetch_clauses(draft: dict, request_id: str) -> list[dict]:
    """Relevant public policy wording from rag-service (service identity). Best effort: the check still runs without it."""
    query = (f"{draft['claim_type'].replace('_', ' ')} claim: {draft['description']} "
             "exclusions waiting period claim documents conditions")
    try:
        data = call_service(RAG_URL, "/retrieve", "POST",
                            {"query": query[:2000], "plan_id": draft["plan_id"], "category": draft["category"], "top": 5},
                            user=SERVICE_IDENTITY(SERVICE), request_id=request_id, timeout=30.0)
    except HttpError as exc:
        log(SERVICE, "warn", "policy clauses unavailable", reason=exc.code)
        return []
    keys = ("ref", "title", "section", "text")
    return [{k: str(c[k]) for k in keys} for c in data.get("items", [])[:5] if isinstance(c, dict) and all(k in c for k in keys)]


def fetch_kyc_status(user: CurrentUser, request_id: str) -> str:
    return kyc.kyc_status(user, request_id)


def require_kyc(user: CurrentUser, request_id: str) -> None:
    """Guardrail: only customers with verified KYC can file claims."""
    status = fetch_kyc_status(user, request_id)
    if status != "VERIFIED":
        raise blocked("kyc_required", 403, user, {"kyc_status": status})


# ---- shared claim rules ------------------------------------------------------------------------------
def used_cover(conn, policy_id: str, exclude_claim_id: Optional[str] = None) -> float:
    """Money already committed on a policy: approved/settled amounts, plus the claimed amount of claims still pending."""
    row = conn.execute(
        """SELECT COALESCE(SUM(CASE WHEN status IN ('APPROVED','SETTLED') THEN COALESCE(approved_amount, 0)
                                    WHEN status IN ('SUBMITTED','FLAGGED') THEN claim_amount ELSE 0 END), 0)
           FROM claims WHERE policy_id = ? AND id != ?""", (policy_id, exclude_claim_id or "")).fetchone()
    return float(row[0])


def check_remaining_cover(policy: dict, amount: float, user: CurrentUser, exclude_claim_id: Optional[str] = None,
                          conn=None) -> None:
    """Guardrail: all claims on a policy together can never exceed its sum insured.
    Pass `conn` inside a write transaction (begin_write) so the check and the write are atomic; without it this is
    an early, advisory check that gives the customer a clear error before they upload documents."""
    if conn is None:
        with _db() as own:
            remaining = policy["sum_insured"] - used_cover(own, policy["id"], exclude_claim_id)
    else:
        remaining = policy["sum_insured"] - used_cover(conn, policy["id"], exclude_claim_id)
    if amount > remaining + 0.005:
        raise blocked("claim_exceeds_remaining_cover", 422, user,
                      {"remaining_cover": round(max(remaining, 0), 2), "sum_insured": policy["sum_insured"]}, ref=policy["id"])


def draft_checklist(draft: dict) -> list[dict]:
    return checklist_for(draft["category"], draft["claim_type"], supplementary=bool(draft.get("parent_claim_id"))) or []


def find_duplicate(sha: str, text_hash: str, draft_id: str, user_id: Optional[str], conn=None) -> Optional[str]:
    """Where this bill was already used (same file bytes OR same text).
    user_id given (upload time): submitted claims, other customers' drafts and appeals; the customer's own unfinished
      drafts do not count (they may simply be starting again).
    user_id None (submit time): submitted claims and appeals, including the customer's own, so two drafts with the
      same bill can never both become claims."""
    def lookup(c):
        row = c.execute(
            """SELECT cl.claim_number FROM claim_documents d JOIN claim_drafts r ON r.id = d.draft_id
               LEFT JOIN claims cl ON cl.id = r.claim_id
               WHERE (d.sha256 = ? OR d.text_hash = ?) AND d.draft_id != ?
                 AND (r.status = 'SUBMITTED' OR (? IS NOT NULL AND r.user_id != ?)) LIMIT 1""",
            (sha, text_hash, draft_id, user_id, user_id)).fetchone()
        if row is None:
            row = c.execute("""SELECT cl.claim_number FROM appeal_documents d JOIN claim_appeals a ON a.id = d.appeal_id
                               JOIN claims cl ON cl.id = a.claim_id WHERE d.sha256 = ? OR d.text_hash = ? LIMIT 1""",
                            (sha, text_hash)).fetchone()
        return row

    if conn is None:
        with _db() as own:
            row = lookup(own)
    else:
        row = lookup(conn)
    if row is None:
        return None
    return f"claim {row[0]}" if row[0] else "another claim"


def _check_policy(policy: dict, incident_date: date, claim_amount: float) -> date:
    if policy["status"] != "ACTIVE":
        raise HttpError(409, "policy_not_active")
    start, end = date.fromisoformat(policy["start_date"]), date.fromisoformat(policy["end_date"])
    if not (start <= incident_date <= end) or incident_date > date.today():
        raise HttpError(422, "incident_outside_coverage")
    if claim_amount > policy["sum_insured"]:
        raise HttpError(422, "claim_exceeds_sum_insured", {"sum_insured": policy["sum_insured"]})
    return start


def _insert_claim(conn, user: CurrentUser, policy: dict, policy_start: date, claim_type: str, incident_date: date,
                  claim_amount: float, description: str, parent_claim_id: Optional[str] = None):
    now = int(time.time())
    prior = conn.execute("SELECT COUNT(*) FROM claims WHERE user_id = ?", (user.id,)).fetchone()[0]
    score, reasons = fraud_score(claim_amount=claim_amount, sum_insured=policy["sum_insured"], policy_start=policy_start,
                                 incident_date=incident_date, prior_claims=prior, description=description)
    status = "FLAGGED" if score >= FLAG_THRESHOLD else "SUBMITTED"
    claim_id = str(uuid.uuid4())
    conn.execute(
        """INSERT INTO claims (id, claim_number, policy_id, policy_number, user_id, claim_type, incident_date, claim_amount,
           description, status, fraud_score, fraud_reasons, parent_claim_id, kind, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (claim_id, f"CLM-{now}-{claim_id[:6].upper()}", policy["id"], policy["policy_number"], user.id, claim_type,
         incident_date.isoformat(), claim_amount, description, status, score, json.dumps(reasons), parent_claim_id,
         "SUPPLEMENTARY" if parent_claim_id else "ORIGINAL", now, now),
    )
    return conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()


def record_ai_hits(hits: list[str], user: Optional[CurrentUser], ref: str) -> None:
    for rule in dict.fromkeys(hits):  # de-duplicated, order kept
        guardrail(rule, user=user, ref=ref)


# ---- AI report attached to claims --------------------------------------------------------------------
def _doc_public(row) -> dict:
    a = json.loads(row["analysis"])
    return {"id": row["id"], "doc_key": row["doc_key"], "label": DOCS.get(row["doc_key"], {}).get("label", row["doc_key"]),
            "filename": row["filename"], "pages": row["pages"], "size_bytes": row["size_bytes"], "verdict": row["verdict"],
            "summary": a.get("summary"), "issues": a.get("issues", []), "facts": a.get("facts", []),
            "detected_type": a.get("detected_type"), "uploaded_at": row["created_at"]}


def _assessment_for(raw: Optional[str], user: CurrentUser) -> Optional[dict]:
    if not raw:
        return None
    a = json.loads(raw)
    if not is_staff(user):
        # Notes, detailed server findings and the model name are for the claims team. Hiding the findings also stops the
        # pre-check being used as an oracle to tune a document until it passes.
        for key in ("agent_notes", "server_findings", "model", "guardrail_hits"):
            a.pop(key, None)
    return a


def _appeal_public(row, docs: list[dict], user: CurrentUser) -> dict:
    a = {k: row[k] for k in ("id", "status", "reason", "prior_status", "prior_amount", "reviewer_note", "decided_amount",
                             "created_at", "decided_at")}
    a["documents"] = docs
    if is_staff(user):
        a["ai_review"] = json.loads(row["ai_review"]) if row["ai_review"] else None
        a["reviewer_id"] = row["reviewer_id"]
    return a


def _attach_ai(conn, claims: list[dict], user: CurrentUser) -> list[dict]:
    """Adds the AI report, documents, appeal and supplementary links to claims (one query per kind, not per claim)."""
    ids = [c["id"] for c in claims]
    if not ids:
        return claims
    marks = ",".join("?" * len(ids))
    drafts = {r["claim_id"]: r for r in conn.execute(
        f"SELECT id, claim_id, assessment FROM claim_drafts WHERE claim_id IN ({marks})", ids)}
    docs: dict[str, list] = {}
    if drafts:
        dmarks = ",".join("?" * len(drafts))
        for r in conn.execute(f"""SELECT id, draft_id, doc_key, filename, size_bytes, pages, verdict, analysis, created_at
                                  FROM claim_documents WHERE draft_id IN ({dmarks}) ORDER BY created_at""",
                              [d["id"] for d in drafts.values()]):
            docs.setdefault(r["draft_id"], []).append(_doc_public(r))
    appeals = {r["claim_id"]: r for r in conn.execute(f"SELECT * FROM claim_appeals WHERE claim_id IN ({marks})", ids)}
    appeal_docs: dict[str, list] = {}
    if appeals:
        amarks = ",".join("?" * len(appeals))
        for r in conn.execute(f"""SELECT id, appeal_id, filename, size_bytes, pages, verdict, analysis, created_at
                                  FROM appeal_documents WHERE appeal_id IN ({amarks}) ORDER BY created_at""",
                              [a["id"] for a in appeals.values()]):
            appeal_docs.setdefault(r["appeal_id"], []).append(
                {**_doc_public({**dict(r), "doc_key": "appeal_document"}), "label": "Appeal document"})
    parents = {r["id"]: r["claim_number"] for r in conn.execute(
        f"SELECT id, claim_number FROM claims WHERE id IN (SELECT parent_claim_id FROM claims WHERE id IN ({marks}))", ids)}
    children: dict[str, list] = {}
    for r in conn.execute(f"""SELECT id, parent_claim_id, claim_number, status, claim_amount, approved_amount FROM claims
                              WHERE parent_claim_id IN ({marks}) ORDER BY created_at""", ids):
        children.setdefault(r["parent_claim_id"], []).append({k: r[k] for k in r.keys() if k != "parent_claim_id"})
    for c in claims:
        d = drafts.get(c["id"])
        c["ai_assessment"] = _assessment_for(d["assessment"], user) if d else None
        c["documents"] = docs.get(d["id"], []) if d else []
        a = appeals.get(c["id"])
        c["appeal"] = _appeal_public(a, appeal_docs.get(a["id"], []), user) if a else None
        c["parent_claim_number"] = parents.get(c.get("parent_claim_id"))
        c["supplementary_claims"] = children.get(c["id"], [])
    return claims


# ---- direct filing -----------------------------------------------------------------------------------
@app.post("/claims", status_code=201)
def file_claim(body: ClaimIn, request: Request, user: CurrentUser = Depends(require_roles("customer"))):
    require_kyc(user, request.state.request_id)
    policy = fetch_policy(body.policy_id, user, request.state.request_id)
    start = _check_policy(policy, body.incident_date, body.claim_amount)
    with _db() as conn:
        begin_write(conn)  # cover check + insert are atomic: parallel claims cannot both squeeze under the limit
        check_remaining_cover(policy, body.claim_amount, user, conn=conn)
        row = _insert_claim(conn, user, policy, start, body.claim_type, body.incident_date, body.claim_amount, body.description)
    log(SERVICE, "info", "claim filed", claimId=row["id"], status=row["status"], fraudScore=row["fraud_score"])
    notify(user.id, "Claim received", f"Claim {row['claim_number']} for policy {row['policy_number']} has been received.",
           request.state.request_id)
    return _public(row, user)


# ---- AI-guided filing (drafts) -----------------------------------------------------------------------
def _load_draft(conn, draft_id: str, user: CurrentUser, *, open_only: bool = False):
    row = conn.execute(DRAFT_BY_ID, (draft_id,)).fetchone()
    if row is None or row["user_id"] != user.id:  # 404, not 403: do not reveal other customers' drafts
        raise HttpError(404, "draft_not_found")
    if open_only and row["status"] != "OPEN":
        raise HttpError(409, "draft_already_submitted", {"claim_id": row["claim_id"]})
    if row["status"] == "OPEN" and row["updated_at"] < int(time.time()) - DRAFT_TTL_SECONDS:
        raise HttpError(410, "draft_expired")
    return row


def _reserve(conn, draft_id: str, column: str, limit: int, error: str) -> None:
    """Atomically counts one paid attempt (upload / assessment) on an OPEN draft, or refuses it."""
    cur = conn.execute(f"UPDATE claim_drafts SET {column} = {column} + 1 WHERE id = ? AND status = 'OPEN' AND {column} < ?",
                       (draft_id, limit))
    if cur.rowcount != 1:
        status = conn.execute("SELECT status FROM claim_drafts WHERE id = ?", (draft_id,)).fetchone()["status"]
        raise HttpError(409, "draft_already_submitted") if status != "OPEN" else HttpError(429, error)


def _draft_docs(conn, draft_id: str) -> dict:
    return {r["doc_key"]: r for r in conn.execute("SELECT * FROM claim_documents WHERE draft_id = ?", (draft_id,))}


def _draft_view(conn, row, user: CurrentUser) -> dict:
    d = dict(row)
    docs = _draft_docs(conn, d["id"])
    d["checklist"] = [{**item, "document": _doc_public(docs[item["key"]]) if item["key"] in docs else None}
                      for item in draft_checklist(d)]
    d["ready_for_assessment"] = all(i["document"] for i in d["checklist"] if i["required"])
    d["assessment"] = _assessment_for(d["assessment"], user)
    d["uploads_left"] = max(0, MAX_UPLOADS_PER_DRAFT - d["uploads"])
    d["parent_claim_number"] = None
    if d.get("parent_claim_id"):
        parent = conn.execute("SELECT claim_number FROM claims WHERE id = ?", (d["parent_claim_id"],)).fetchone()
        d["parent_claim_number"] = parent["claim_number"] if parent else None
    return d


def _with_parent(draft: dict) -> dict:
    """Adds a one-line summary of the original claim, so the AI judges a supplementary claim in context."""
    if not draft.get("parent_claim_id"):
        return draft
    with _db() as conn:
        p = conn.execute(CLAIM_BY_ID, (draft["parent_claim_id"],)).fetchone()
    if p is None:
        return draft
    return {**draft, "parent_summary": f"claim {p['claim_number']} ({p['claim_type']}, incident {p['incident_date']}, "
                                       f"claimed {p['claim_amount']}, status {p['status']}, approved {p['approved_amount']})"}


def _new_draft(user: CurrentUser, policy: dict, claim_type: str, incident_date: date, claim_amount: float, description: str,
               parent_claim_id: Optional[str] = None) -> dict:
    now = int(time.time())
    draft_id = str(uuid.uuid4())
    purge_expired_drafts()  # abandoned drafts (all users): remove them and their uploaded files
    with _db() as conn:
        begin_write(conn)  # limits below are counted and enforced in the same locked transaction as the insert
        open_count = conn.execute("SELECT COUNT(*) FROM claim_drafts WHERE user_id = ? AND status = 'OPEN'", (user.id,)).fetchone()[0]
        if open_count >= MAX_OPEN_DRAFTS:
            raise HttpError(429, "too_many_open_drafts")
        if parent_claim_id:
            existing = conn.execute(
                """SELECT (SELECT COUNT(*) FROM claims WHERE parent_claim_id = ?) +
                          (SELECT COUNT(*) FROM claim_drafts WHERE parent_claim_id = ? AND status = 'OPEN')""",
                (parent_claim_id, parent_claim_id)).fetchone()[0]
            if existing >= MAX_SUPPLEMENTARY_PER_CLAIM:
                raise blocked("supplementary_limit_reached", 429, user, {"max": MAX_SUPPLEMENTARY_PER_CLAIM}, ref=parent_claim_id)
        conn.execute(
            """INSERT INTO claim_drafts (id, user_id, policy_id, policy_number, plan_id, plan_name, category, claim_type,
               incident_date, claim_amount, description, status, parent_claim_id, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,'OPEN',?,?,?)""",
            (draft_id, user.id, policy["id"], policy["policy_number"], policy.get("plan_id"), policy.get("plan_name"),
             policy.get("category", ""), claim_type, incident_date.isoformat(), claim_amount, description, parent_claim_id,
             now, now),
        )
        view = _draft_view(conn, conn.execute(DRAFT_BY_ID, (draft_id,)).fetchone(), user)
    log(SERVICE, "info", "claim draft created", draftId=draft_id, category=policy.get("category"), claimType=claim_type,
        supplementary=bool(parent_claim_id))
    return view


@app.post("/claims/drafts", status_code=201)
def create_draft(body: ClaimIn, request: Request, user: CurrentUser = Depends(require_roles("customer"))):
    require_kyc(user, request.state.request_id)
    policy = fetch_policy(body.policy_id, user, request.state.request_id)
    _check_policy(policy, body.incident_date, body.claim_amount)
    category = policy.get("category", "")
    if checklist_for(category, body.claim_type) is None:
        raise HttpError(422, "claim_type_not_applicable", {"category": category, "allowed": claim_types_for(category)})
    check_remaining_cover(policy, body.claim_amount, user)
    return _new_draft(user, policy, body.claim_type, body.incident_date, body.claim_amount, body.description)


def check_supplementary_parent(conn, claim_id: str, user: CurrentUser):
    """Rules for adding bills to a claim. Checked when the draft starts AND again at submit (the parent may change).
    One expense must never be paid twice: no supplementary while the original is being appealed, none on a rejected
    claim (appeal instead), and none on a claim filed without documents (nothing to compare the new bills against)."""
    parent = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
    if parent is None or parent["user_id"] != user.id:
        raise HttpError(404, "claim_not_found")
    if parent["kind"] == "SUPPLEMENTARY":
        raise HttpError(409, "add_to_the_original_claim")
    if parent["status"] == "REJECTED":
        raise HttpError(409, "claim_rejected_use_appeal")
    if conn.execute("SELECT 1 FROM claim_appeals WHERE claim_id = ? AND status = 'OPEN'", (claim_id,)).fetchone():
        raise blocked("supplementary_while_appeal_open", 409, user, ref=claim_id)
    if not conn.execute("SELECT 1 FROM claim_drafts WHERE claim_id = ?", (claim_id,)).fetchone():
        raise HttpError(409, "original_claim_has_no_documents")
    return parent


@app.post("/claims/{claim_id}/supplementary", status_code=201)
def create_supplementary(claim_id: str, body: SupplementaryIn, request: Request,
                         user: CurrentUser = Depends(require_roles("customer"))):
    """More expenses from an incident already claimed (follow-up treatment, more repairs...). Starts a linked draft that
    goes through the same document checks, AI pre-check and agent decision."""
    with _db() as conn:
        parent = check_supplementary_parent(conn, claim_id, user)
    require_kyc(user, request.state.request_id)
    policy = fetch_policy(parent["policy_id"], user, request.state.request_id)
    incident = date.fromisoformat(parent["incident_date"])
    _check_policy(policy, incident, body.claim_amount)
    if policy.get("category") not in SUPPLEMENTARY:
        raise HttpError(422, "supplementary_not_applicable", {"category": policy.get("category")})
    check_remaining_cover(policy, body.claim_amount, user)
    return _new_draft(user, policy, parent["claim_type"], incident, body.claim_amount, body.description,
                      parent_claim_id=claim_id)


@app.get("/claims/drafts/{draft_id}")
def get_draft(draft_id: str, user: CurrentUser = Depends(require_roles("customer"))):
    with _db() as conn:
        return _draft_view(conn, _load_draft(conn, draft_id, user), user)


@app.post("/claims/drafts/{draft_id}/documents", status_code=201)
def upload_document(draft_id: str, body: DocumentUploadIn, request: Request,
                    user: CurrentUser = Depends(require_roles("customer"))):
    with _db() as conn:
        draft = dict(_load_draft(conn, draft_id, user, open_only=True))
    spec = next((c for c in draft_checklist(draft) if c["key"] == body.doc_key), None)
    if spec is None:
        raise HttpError(422, "document_not_in_checklist")
    with _db() as conn:  # count the attempt before parsing and before the (paid) AI call, atomically
        _reserve(conn, draft_id, "uploads", MAX_UPLOADS_PER_DRAFT, "upload_limit_reached")
    data = documents.decode_pdf(body.content_base64)
    text, pages = documents.extract_text(data)
    text_hash = documents.text_fingerprint(text)
    duplicate_of = find_duplicate(documents.sha256(data), text_hash, draft_id, user.id)
    if duplicate_of:  # guardrail: the same bill cannot be claimed twice (no AI call needed)
        analysis = assistant.duplicate_analysis(duplicate_of)
    else:
        policy = fetch_policy(draft["policy_id"], user, request.state.request_id)
        analysis = assistant.analyze_document(spec, _with_parent(draft), policy, text)
    record_ai_hits(analysis.get("guardrail_hits", []), user, draft_id)
    now = int(time.time())
    doc_id = str(uuid.uuid4())
    with _db() as conn:
        # First statement takes the write lock: a submit that won the race makes this match nothing -> 409, no change.
        # Any change to the documents bumps docs_version and invalidates an earlier assessment.
        cur = conn.execute("""UPDATE claim_drafts SET docs_version = docs_version + 1, verdict = NULL, assessment = NULL,
                              updated_at = ? WHERE id = ? AND status = 'OPEN'""", (now, draft_id))
        if cur.rowcount != 1:
            raise HttpError(409, "draft_already_submitted")
        conn.execute("DELETE FROM claim_documents WHERE draft_id = ? AND doc_key = ?", (draft_id, body.doc_key))  # re-upload
        conn.execute(
            """INSERT INTO claim_documents (id, draft_id, doc_key, filename, size_bytes, pages, sha256, text_hash, content,
               verdict, analysis, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (doc_id, draft_id, body.doc_key, documents.safe_filename(body.filename), len(data), pages, documents.sha256(data),
             text_hash, data, analysis["verdict"], json.dumps(analysis), now),
        )
        view = _draft_view(conn, conn.execute(DRAFT_BY_ID, (draft_id,)).fetchone(), user)
    log(SERVICE, "info", "claim document analysed", draftId=draft_id, docKey=body.doc_key, verdict=analysis["verdict"],
        pages=pages)
    return {"document": next(i["document"] for i in view["checklist"] if i["key"] == body.doc_key), "draft": view}


@app.post("/claims/drafts/{draft_id}/assess")
def assess_draft(draft_id: str, request: Request, user: CurrentUser = Depends(require_roles("customer"))):
    with _db() as conn:
        draft = dict(_load_draft(conn, draft_id, user, open_only=True))
        rows = _draft_docs(conn, draft_id)
        checklist = draft_checklist(draft)
        missing = [c["label"] for c in checklist if c["required"] and c["key"] not in rows]
        if missing:
            raise HttpError(409, "documents_missing", {"missing": missing})
        _reserve(conn, draft_id, "assessments", MAX_ASSESSMENTS_PER_DRAFT, "assessment_limit_reached")
    policy = fetch_policy(draft["policy_id"], user, request.state.request_id)
    _check_policy(policy, date.fromisoformat(draft["incident_date"]), draft["claim_amount"])  # policy may have changed
    docs = {k: {"verdict": r["verdict"], "sha256": r["sha256"], "analysis": json.loads(r["analysis"])} for k, r in rows.items()}
    clauses = fetch_clauses(draft, request.state.request_id)
    result = assistant.assess(_with_parent(draft), policy, checklist, docs, clauses)
    record_ai_hits(result.get("guardrail_hits", []), user, draft_id)
    with _db() as conn:
        # Only store the result if the documents it was based on are still the current ones.
        cur = conn.execute("""UPDATE claim_drafts SET verdict = ?, assessment = ?, updated_at = ?
                              WHERE id = ? AND status = 'OPEN' AND docs_version = ?""",
                           (result["verdict"], json.dumps(result), int(time.time()), draft_id, draft["docs_version"]))
        if cur.rowcount != 1:
            raise HttpError(409, "documents_changed")
        view = _draft_view(conn, conn.execute(DRAFT_BY_ID, (draft_id,)).fetchone(), user)
    log(SERVICE, "info", "claim pre-assessed", draftId=draft_id, verdict=result["verdict"], clauses=len(clauses))
    return view


@app.post("/claims/drafts/{draft_id}/submit", status_code=201)
def submit_draft(draft_id: str, request: Request, user: CurrentUser = Depends(require_roles("customer"))):
    with _db() as conn:
        draft = dict(_load_draft(conn, draft_id, user, open_only=True))
    if not draft["assessment"]:
        raise HttpError(409, "assessment_required")
    require_kyc(user, request.state.request_id)  # KYC may have been reset since the draft started
    incident = date.fromisoformat(draft["incident_date"])
    policy = fetch_policy(draft["policy_id"], user, request.state.request_id)
    start = _check_policy(policy, incident, draft["claim_amount"])
    with _db() as conn:
        # One locked transaction: claim the draft, then re-check everything that other requests could have changed.
        # Any failure rolls the whole thing back (the draft stays OPEN, no claim is created).
        begin_write(conn)
        cur = conn.execute("""UPDATE claim_drafts SET status = 'SUBMITTED', updated_at = ?
                              WHERE id = ? AND status = 'OPEN' AND assessment IS NOT NULL AND docs_version = ?""",
                           (int(time.time()), draft_id, draft["docs_version"]))
        if cur.rowcount != 1:
            raise HttpError(409, "draft_changed_or_submitted")
        if draft.get("parent_claim_id"):
            check_supplementary_parent(conn, draft["parent_claim_id"], user)  # parent rejected / under appeal since?
        for doc in conn.execute("SELECT sha256, text_hash FROM claim_documents WHERE draft_id = ?", (draft_id,)).fetchall():
            # Against everything submitted, INCLUDING this customer's own other claims: one bill, one payment.
            where = find_duplicate(doc["sha256"], doc["text_hash"] or "", draft_id, None, conn=conn)
            if where:
                raise blocked("duplicate_document", 409, user, {"already_used_in": where}, ref=draft_id)
        check_remaining_cover(policy, draft["claim_amount"], user, conn=conn)
        row = _insert_claim(conn, user, policy, start, draft["claim_type"], incident, draft["claim_amount"], draft["description"],
                            parent_claim_id=draft.get("parent_claim_id"))
        conn.execute("UPDATE claim_drafts SET claim_id = ? WHERE id = ?", (row["id"], draft_id))
        claim = _attach_ai(conn, [_public(row, user)], user)[0]
    log(SERVICE, "info", "claim filed", claimId=row["id"], status=row["status"], fraudScore=row["fraud_score"],
        aiVerdict=draft["verdict"], via="assistant")
    notify(user.id, "Claim received",
           f"Claim {row['claim_number']} for policy {row['policy_number']} has been received with "
           f"{len(claim['documents'])} documents. Our claims team will review it.", request.state.request_id)
    return claim


# ---- read / decide / settle --------------------------------------------------------------------------
@app.get("/claims")
def list_claims(status: Optional[str] = Query(default=None, pattern="^(SUBMITTED|FLAGGED|APPROVED|REJECTED|SETTLED)$"),
                user: CurrentUser = Depends(require_user)):
    sql, args = "SELECT * FROM claims WHERE 1=1", []
    if not is_staff(user):
        sql += " AND user_id = ?"
        args.append(user.id)
    if status:
        sql += " AND status = ?"
        args.append(status)
    with _db() as conn:
        rows = conn.execute(sql + " ORDER BY created_at DESC LIMIT 500", args).fetchall()
        return {"items": _attach_ai(conn, [_public(r, user) for r in rows], user)}


@app.get("/claims/guardrails")
def guardrails(_admin: CurrentUser = Depends(require_roles("admin"))):
    """Guardrail hits for the admin dashboard (declared before /claims/{claim_id} so it is not read as an id)."""
    with _db() as conn:
        return guardrail_summary(conn, SERVICE)


@app.get("/claims/{claim_id}")
def get_claim(claim_id: str, user: CurrentUser = Depends(require_user)):
    with _db() as conn:
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        if row is None or (row["user_id"] != user.id and not is_staff(user)):
            raise HttpError(404, "claim_not_found")
        return _attach_ai(conn, [_public(row, user)], user)[0]


@app.get("/claims/{claim_id}/documents/{doc_id}")
def download_document(claim_id: str, doc_id: str, user: CurrentUser = Depends(require_user)):
    """The original PDF, for the claim owner and for staff reviewing the claim."""
    with _db() as conn:
        row = conn.execute(
            """SELECT d.filename, d.content, c.user_id FROM claim_documents d JOIN claim_drafts r ON r.id = d.draft_id
               JOIN claims c ON c.id = r.claim_id WHERE c.id = ? AND d.id = ?""", (claim_id, doc_id)).fetchone()
    if row is None or (row["user_id"] != user.id and not is_staff(user)):
        raise HttpError(404, "document_not_found")
    return Response(content=bytes(row["content"]), media_type="application/pdf", headers={
        "content-disposition": f'inline; filename="{documents.safe_filename(row["filename"])}"',
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
    })


@app.get("/claims/{claim_id}/appeal/documents/{doc_id}")
def download_appeal_document(claim_id: str, doc_id: str, user: CurrentUser = Depends(require_user)):
    with _db() as conn:
        row = conn.execute(
            """SELECT d.filename, d.content, c.user_id FROM appeal_documents d JOIN claim_appeals a ON a.id = d.appeal_id
               JOIN claims c ON c.id = a.claim_id WHERE c.id = ? AND d.id = ?""", (claim_id, doc_id)).fetchone()
    if row is None or (row["user_id"] != user.id and not is_staff(user)):
        raise HttpError(404, "document_not_found")
    return Response(content=bytes(row["content"]), media_type="application/pdf", headers={
        "content-disposition": f'inline; filename="{documents.safe_filename(row["filename"])}"',
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
    })


# ---- appeals -----------------------------------------------------------------------------------------
def _appealable(row) -> bool:
    partial = row["status"] == "APPROVED" and (row["approved_amount"] or 0) < row["claim_amount"]
    return row["status"] == "REJECTED" or partial


def _check_no_supplementary(conn, claim_id: str, user: CurrentUser) -> None:
    """An appeal and a supplementary claim on the same claim could pay one expense twice, so they are exclusive:
    appeal first (supplementary is blocked while it is open), or withdraw/finish the extra bills first."""
    busy = conn.execute(
        """SELECT (SELECT COUNT(*) FROM claims WHERE parent_claim_id = ? AND status != 'REJECTED') +
                  (SELECT COUNT(*) FROM claim_drafts WHERE parent_claim_id = ? AND status = 'OPEN')""",
        (claim_id, claim_id)).fetchone()[0]
    if busy:
        raise blocked("appeal_while_supplementary_exists", 409, user, ref=claim_id)


@app.post("/claims/{claim_id}/appeal", status_code=201)
def file_appeal(claim_id: str, body: AppealIn, request: Request, user: CurrentUser = Depends(require_roles("customer"))):
    """One appeal per claim, against a rejection or a partial approval (before settlement), within 30 days.
    New PDFs are checked by the AI; the AI reviews the appeal for the admin, who decides."""
    with _db() as conn:
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        if row is None or row["user_id"] != user.id:
            raise HttpError(404, "claim_not_found")
        if conn.execute("SELECT 1 FROM claim_appeals WHERE claim_id = ?", (claim_id,)).fetchone():
            raise HttpError(409, "appeal_exists")
        _check_no_supplementary(conn, claim_id, user)
        original = conn.execute("SELECT assessment FROM claim_drafts WHERE claim_id = ?", (claim_id,)).fetchone()
    if not _appealable(row):
        raise HttpError(409, "not_appealable", {"status": row["status"]})
    if row["updated_at"] < int(time.time()) - APPEAL_WINDOW_DAYS * 86400:
        raise blocked("appeal_window_closed", 409, user, {"days": APPEAL_WINDOW_DAYS}, ref=claim_id)
    spec = {"label": "Supporting document for an appeal",
            "hint": "New evidence the customer gives for why the claim decision should change."}
    claim = dict(row)
    files = []
    for d in body.documents:  # all files are validated before any AI call
        data = documents.decode_pdf(d.content_base64)
        text, pages = documents.extract_text(data)
        files.append((d.filename, data, text, pages))
    analysed = []
    for filename, data, text, pages in files:
        text_hash = documents.text_fingerprint(text)
        duplicate_of = find_duplicate(documents.sha256(data), text_hash, "", None)
        analysis = (assistant.duplicate_analysis(duplicate_of) if duplicate_of
                    else assistant.analyze_document(spec, claim, {}, text))
        record_ai_hits(analysis.get("guardrail_hits", []), user, claim_id)
        analysed.append({"filename": filename, "data": data, "pages": pages, "text_hash": text_hash,
                         "verdict": analysis["verdict"], "analysis": analysis})
    review = assistant.review_appeal(claim, json.loads(original["assessment"]) if original and original["assessment"] else None,
                                     body.reason, analysed)
    record_ai_hits(review.get("guardrail_hits", []), user, claim_id)
    now = int(time.time())
    appeal_id = str(uuid.uuid4())
    with _db() as conn:
        begin_write(conn)
        # The claim may have moved on during the AI calls (settled, or extra bills added): re-check under the lock.
        current = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        if current["status"] != row["status"] or current["approved_amount"] != row["approved_amount"]:
            raise HttpError(409, "claim_changed_during_appeal")
        _check_no_supplementary(conn, claim_id, user)
        try:
            conn.execute(
                """INSERT INTO claim_appeals (id, claim_id, user_id, reason, status, prior_status, prior_amount, ai_review, created_at)
                   VALUES (?,?,?,?, 'OPEN', ?,?,?,?)""",
                (appeal_id, claim_id, user.id, body.reason, row["status"], row["approved_amount"], json.dumps(review), now))
        except sqlite3.IntegrityError as exc:  # a parallel request filed one first
            raise HttpError(409, "appeal_exists") from exc
        for a in analysed:
            conn.execute(
                """INSERT INTO appeal_documents (id, appeal_id, filename, size_bytes, pages, sha256, text_hash, content, verdict,
                   analysis, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (str(uuid.uuid4()), appeal_id, documents.safe_filename(a["filename"]), len(a["data"]), a["pages"],
                 documents.sha256(a["data"]), a["text_hash"], a["data"], a["verdict"], json.dumps(a["analysis"]), now))
        result = _attach_ai(conn, [_public(conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone(), user)], user)[0]
    guardrail("appeal_filed", severity="info", user=user, ref=claim_id, detail=review["recommendation"])
    notify(user.id, "Appeal received", f"Your appeal on claim {row['claim_number']} has been received. "
                                       "A senior reviewer will look at it.", request.state.request_id)
    return result


def _check_upheld_amount(row, appeal, amount: float) -> None:
    if amount > row["claim_amount"]:
        raise HttpError(422, "approved_exceeds_claimed")
    if appeal["prior_amount"] and amount <= appeal["prior_amount"]:
        raise HttpError(422, "upheld_amount_must_exceed_previous", {"previous": appeal["prior_amount"]})


@app.post("/claims/{claim_id}/appeal/decision")
def decide_appeal(claim_id: str, body: AppealDecisionIn, request: Request,
                  admin: CurrentUser = Depends(require_roles("admin"))):
    """Admin decision on an appeal. Must not be the person who made the original decision (a second pair of eyes)."""
    with _db() as conn:
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        appeal = conn.execute("SELECT * FROM claim_appeals WHERE claim_id = ?", (claim_id,)).fetchone()
    if row is None or appeal is None:
        raise HttpError(404, "appeal_not_found")
    if appeal["status"] != "OPEN":
        raise HttpError(409, "appeal_already_decided")
    if row["user_id"] == admin.id:
        raise HttpError(403, "cannot_review_own_claim")
    if row["reviewer_id"] == admin.id:
        raise HttpError(403, "original_reviewer_cannot_decide_appeal")
    policy = None
    if body.decision == "UPHELD":
        _check_upheld_amount(row, appeal, body.approved_amount)
        policy = fetch_policy(row["policy_id"], SERVICE_IDENTITY(SERVICE), request.state.request_id)
    now = int(time.time())
    with _db() as conn:
        begin_write(conn)  # cover check and status changes in one locked transaction (two admins cannot both overpay)
        if policy is not None:
            check_remaining_cover(policy, body.approved_amount, admin, exclude_claim_id=claim_id, conn=conn)
        cur = conn.execute("""UPDATE claim_appeals SET status = ?, reviewer_id = ?, reviewer_note = ?, decided_amount = ?,
                              decided_at = ? WHERE id = ? AND status = 'OPEN'""",
                           (body.decision, admin.id, body.note, body.approved_amount if body.decision == "UPHELD" else None,
                            now, appeal["id"]))
        if cur.rowcount != 1:
            raise HttpError(409, "appeal_already_decided")
        if body.decision == "UPHELD":
            # Only from the state the appeal was filed against (never re-opens a settled claim).
            cur = conn.execute("""UPDATE claims SET status = 'APPROVED', approved_amount = ?, reviewer_id = ?, reviewer_note = ?,
                                  updated_at = ? WHERE id = ? AND status = ?""",
                               (body.approved_amount, admin.id, f"Appeal upheld: {body.note}", now, claim_id,
                                appeal["prior_status"]))
            if cur.rowcount != 1:
                raise HttpError(409, "claim_changed_since_appeal")
        result = _attach_ai(conn, [_out(conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone())], admin)[0]
    ai = json.loads(appeal["ai_review"] or "{}").get("recommendation")
    agreed = None if ai in (None, "UNCLEAR") else (ai in ("UPHOLD", "PARTIAL")) == (body.decision == "UPHELD")
    guardrail("appeal_decided", severity="info", user=admin, ref=claim_id,
              detail=f"{body.decision}; ai={ai}; agreed={agreed}")
    notify(row["user_id"], f"Appeal {body.decision.lower()}",
           f"Your appeal on claim {row['claim_number']} was {body.decision.lower()}. {body.note}", request.state.request_id)
    return result


# ---- agent decision / settlement ---------------------------------------------------------------------
def _check_decision(conn, row, body: DecisionIn, reviewer: CurrentUser, policy: Optional[dict]) -> None:
    """All rules for an agent/admin decision; runs inside the locked transaction of `decide`."""
    if row is None:
        raise HttpError(404, "claim_not_found")
    if row["status"] not in ("SUBMITTED", "FLAGGED"):
        raise HttpError(409, "invalid_state", {"status": row["status"]})
    if row["user_id"] == reviewer.id:
        raise HttpError(403, "cannot_review_own_claim")  # segregation of duties
    if body.approved_amount and body.approved_amount > row["claim_amount"]:
        raise HttpError(422, "approved_exceeds_claimed")
    if body.decision == "APPROVED" and row["parent_claim_id"]:
        parent = conn.execute("SELECT status FROM claims WHERE id = ?", (row["parent_claim_id"],)).fetchone()
        if parent is None or parent["status"] == "REJECTED":
            raise HttpError(409, "parent_claim_rejected")  # extra bills cannot outlive a rejected original
    if policy is not None:
        # Guardrail: approving cannot push the total paid on the policy over its sum insured.
        check_remaining_cover(policy, body.approved_amount, reviewer, exclude_claim_id=row["id"], conn=conn)


@app.post("/claims/{claim_id}/decision")
def decide(claim_id: str, body: DecisionIn, request: Request, reviewer: CurrentUser = Depends(require_roles("agent", "admin"))):
    with _db() as conn:
        current = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
    policy = None
    if current is not None and body.decision == "APPROVED":
        policy = fetch_policy(current["policy_id"], SERVICE_IDENTITY(SERVICE), request.state.request_id)
    with _db() as conn:
        begin_write(conn)  # checks and the update in one locked transaction: no lost updates between two reviewers
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        _check_decision(conn, row, body, reviewer, policy)
        conn.execute("""UPDATE claims SET status=?, approved_amount=?, reviewer_id=?, reviewer_note=?, updated_at=?
                        WHERE id=? AND status IN ('SUBMITTED','FLAGGED')""",
                     (body.decision, body.approved_amount, reviewer.id, body.note, int(time.time()), claim_id))
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        ai = conn.execute("SELECT verdict FROM claim_drafts WHERE claim_id = ?", (claim_id,)).fetchone()
    # Human in the loop: the agent's decision is final; we record whether it agreed with the AI recommendation.
    ai_verdict = ai["verdict"] if ai else None
    agreed = None if ai_verdict in (None, "NEEDS_MORE_INFO") else (ai_verdict == "LIKELY_ELIGIBLE") == (body.decision == "APPROVED")
    log(SERVICE, "info", "claim decided", claimId=claim_id, decision=body.decision, reviewer=reviewer.id, aiVerdict=ai_verdict,
        agreedWithAi=agreed)
    if agreed is False:
        guardrail("agent_overrode_ai", severity="info", user=reviewer, ref=claim_id, detail=f"ai={ai_verdict}; agent={body.decision}")
    notify(row["user_id"], f"Claim {body.decision.lower()}", f"Claim {row['claim_number']}: {body.decision}. {body.note}",
           request.state.request_id)
    return _out(row)


@app.post("/claims/{claim_id}/settle")
def settle(claim_id: str, request: Request, admin: CurrentUser = Depends(require_roles("admin"))):
    with _db() as conn:
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        if row is None:
            raise HttpError(404, "claim_not_found")
        if row["status"] != "APPROVED":
            raise HttpError(409, "invalid_state", {"status": row["status"]})
        if conn.execute("SELECT 1 FROM claim_appeals WHERE claim_id = ? AND status = 'OPEN'", (claim_id,)).fetchone():
            raise HttpError(409, "appeal_pending")  # the amount may still change: decide the appeal first
        # Conditional: of two concurrent settles (or a settle racing a new appeal) exactly one wins; pay out once.
        cur = conn.execute("""UPDATE claims SET status='SETTLED', updated_at=? WHERE id=? AND status='APPROVED'
                              AND NOT EXISTS (SELECT 1 FROM claim_appeals WHERE claim_id = ? AND status = 'OPEN')""",
                           (int(time.time()), claim_id, claim_id))
        if cur.rowcount != 1:
            raise HttpError(409, "invalid_state")
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
    log(SERVICE, "info", "claim settled", claimId=claim_id, by=admin.id)
    notify(row["user_id"], "Claim settled", f"INR {row['approved_amount']:,.2f} for claim {row['claim_number']} has been paid out.",
           request.state.request_id)
    return _out(row)
