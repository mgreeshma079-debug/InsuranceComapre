"""claims-service: FNOL (first notice of loss), fraud triage, agent decision, settlement."""
import json
import os
import time
import uuid
from datetime import date
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from insure_common import CurrentUser, HttpError, call_service, create_app, db, is_staff, log, notify, require_roles, require_user

from .fraud import fraud_score

SERVICE = "claims-service"
DB = db.db_path(str(Path(__file__).resolve().parent.parent))
POLICY_URL = os.getenv("POLICY_URL", "http://127.0.0.1:8003")
FLAG_THRESHOLD = 0.6
CLAIM_BY_ID = "SELECT * FROM claims WHERE id = ?"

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
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_claims_user ON claims(user_id);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
"""

app = create_app(SERVICE)


class ClaimIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    policy_id: str = Field(min_length=36, max_length=36)
    claim_type: Literal["hospitalisation", "accident", "theft", "death", "trip_cancellation", "medical_emergency", "other"]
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


@app.post("/claims", status_code=201)
def file_claim(body: ClaimIn, request: Request, user: CurrentUser = Depends(require_roles("customer"))):
    policy = fetch_policy(body.policy_id, user, request.state.request_id)
    if policy["status"] != "ACTIVE":
        raise HttpError(409, "policy_not_active")
    start, end = date.fromisoformat(policy["start_date"]), date.fromisoformat(policy["end_date"])
    if not (start <= body.incident_date <= end) or body.incident_date > date.today():
        raise HttpError(422, "incident_outside_coverage")
    if body.claim_amount > policy["sum_insured"]:
        raise HttpError(422, "claim_exceeds_sum_insured", {"sum_insured": policy["sum_insured"]})
    now = int(time.time())
    with db.connect(DB, SCHEMA) as conn:
        prior = conn.execute("SELECT COUNT(*) FROM claims WHERE user_id = ?", (user.id,)).fetchone()[0]
        score, reasons = fraud_score(claim_amount=body.claim_amount, sum_insured=policy["sum_insured"], policy_start=start,
                                     incident_date=body.incident_date, prior_claims=prior, description=body.description)
        status = "FLAGGED" if score >= FLAG_THRESHOLD else "SUBMITTED"
        claim_id = str(uuid.uuid4())
        conn.execute(
            """INSERT INTO claims (id, claim_number, policy_id, policy_number, user_id, claim_type, incident_date, claim_amount,
               description, status, fraud_score, fraud_reasons, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (claim_id, f"CLM-{now}-{claim_id[:6].upper()}", policy["id"], policy["policy_number"], user.id, body.claim_type,
             body.incident_date.isoformat(), body.claim_amount, body.description, status, score, json.dumps(reasons), now, now),
        )
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
    log(SERVICE, "info", "claim filed", claimId=claim_id, status=status, fraudScore=score)
    notify(user.id, "Claim received", f"Claim {row['claim_number']} for policy {row['policy_number']} has been received.",
           request.state.request_id)
    return _public(row, user)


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
    with db.connect(DB, SCHEMA) as conn:
        rows = conn.execute(sql + " ORDER BY created_at DESC LIMIT 500", args).fetchall()
    return {"items": [_public(r, user) for r in rows]}


@app.get("/claims/{claim_id}")
def get_claim(claim_id: str, user: CurrentUser = Depends(require_user)):
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
    if row is None or (row["user_id"] != user.id and not is_staff(user)):
        raise HttpError(404, "claim_not_found")
    return _public(row, user)


@app.post("/claims/{claim_id}/decision")
def decide(claim_id: str, body: DecisionIn, request: Request, reviewer: CurrentUser = Depends(require_roles("agent", "admin"))):
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        if row is None:
            raise HttpError(404, "claim_not_found")
        if row["status"] not in ("SUBMITTED", "FLAGGED"):
            raise HttpError(409, "invalid_state", {"status": row["status"]})
        if row["user_id"] == reviewer.id:
            raise HttpError(403, "cannot_review_own_claim")  # segregation of duties
        if body.approved_amount and body.approved_amount > row["claim_amount"]:
            raise HttpError(422, "approved_exceeds_claimed")
        conn.execute("UPDATE claims SET status=?, approved_amount=?, reviewer_id=?, reviewer_note=?, updated_at=? WHERE id=?",
                     (body.decision, body.approved_amount, reviewer.id, body.note, int(time.time()), claim_id))
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
    log(SERVICE, "info", "claim decided", claimId=claim_id, decision=body.decision, reviewer=reviewer.id)
    notify(row["user_id"], f"Claim {body.decision.lower()}", f"Claim {row['claim_number']}: {body.decision}. {body.note}",
           request.state.request_id)
    return _out(row)


@app.post("/claims/{claim_id}/settle")
def settle(claim_id: str, request: Request, admin: CurrentUser = Depends(require_roles("admin"))):
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
        if row is None:
            raise HttpError(404, "claim_not_found")
        if row["status"] != "APPROVED":
            raise HttpError(409, "invalid_state", {"status": row["status"]})
        conn.execute("UPDATE claims SET status='SETTLED', updated_at=? WHERE id=?", (int(time.time()), claim_id))
        row = conn.execute(CLAIM_BY_ID, (claim_id,)).fetchone()
    log(SERVICE, "info", "claim settled", claimId=claim_id, by=admin.id)
    notify(row["user_id"], "Claim settled", f"INR {row['approved_amount']:,.2f} for claim {row['claim_number']} has been paid out.",
           request.state.request_id)
    return _out(row)
