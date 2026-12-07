"""policy-service: turns a (server-priced) quote into a policy; activated only by payment-service."""
import json
import os
import secrets
import time
import uuid
from datetime import date, timedelta
from pathlib import Path
from typing import Literal

from fastapi import Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from insure_common import CurrentUser, HttpError, call_service, create_app, db, is_staff, log, notify, require_roles, require_user
from insure_common import kyc

SERVICE = "policy-service"
DB = db.db_path(str(Path(__file__).resolve().parent.parent))
QUOTE_URL = os.getenv("QUOTE_URL", "http://127.0.0.1:8002")
FREE_LOOK_DAYS = 15
POLICY_BY_ID = "SELECT * FROM policies WHERE id = ?"

SCHEMA = """
CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY,
  policy_number TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  quote_id TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL,
  insurer TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  category TEXT NOT NULL,
  sum_insured INTEGER NOT NULL,
  premium REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING_PAYMENT','ACTIVE','CANCELLED','EXPIRED')),
  nominee_json TEXT NOT NULL,
  details_json TEXT NOT NULL,
  payment_id TEXT,
  start_date TEXT,
  end_date TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_policies_user ON policies(user_id);
"""

app = create_app(SERVICE)


class Nominee(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=2, max_length=100)
    relation: Literal["spouse", "child", "parent", "sibling", "other"]


class CreatePolicyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quote_id: str = Field(min_length=36, max_length=36)
    nominee: Nominee


class ActivateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    payment_id: str = Field(min_length=1, max_length=64)


def _out(row) -> dict:
    p = dict(row)
    p["nominee"] = json.loads(p.pop("nominee_json"))
    p["details"] = json.loads(p.pop("details_json"))
    return p


def _load_for(conn, policy_id: str, user: CurrentUser) -> dict:
    row = conn.execute(POLICY_BY_ID, (policy_id,)).fetchone()
    # Same 404 for "missing" and "not yours" - avoids leaking which IDs exist (IDOR protection).
    if row is None or (row["user_id"] != user.id and not is_staff(user)):
        raise HttpError(404, "policy_not_found")
    return dict(row)


def _add_years(d: date, years: int) -> date:
    try:
        return d.replace(year=d.year + years)
    except ValueError:  # 29 Feb -> 28 Feb
        return d.replace(year=d.year + years, day=28)


def fetch_quote(quote_id: str, user: CurrentUser, request_id: str) -> dict:
    return call_service(QUOTE_URL, f"/quotes/{quote_id}", user=user, request_id=request_id)


def fetch_kyc_status(user: CurrentUser, request_id: str) -> str:
    return kyc.kyc_status(user, request_id)


@app.post("/policies", status_code=201)
def create_policy(body: CreatePolicyIn, request: Request, user: CurrentUser = Depends(require_roles("customer"))):
    kyc.ensure_verified(fetch_kyc_status(user, request.state.request_id))  # KYC before buying
    quote = fetch_quote(body.quote_id, user, request.state.request_id)
    if quote["expired"]:
        raise HttpError(410, "quote_expired")
    with db.connect(DB, SCHEMA) as conn:
        existing = conn.execute("SELECT * FROM policies WHERE quote_id = ?", (body.quote_id,)).fetchone()
        if existing:
            if existing["user_id"] == user.id and existing["status"] == "PENDING_PAYMENT":
                return _out(existing)  # idempotent retry
            raise HttpError(409, "quote_already_used")
        policy_id = str(uuid.uuid4())
        number = f"IC-{date.today().year}-{secrets.token_hex(4).upper()}"
        conn.execute(
            """INSERT INTO policies (id, policy_number, user_id, quote_id, plan_id, insurer, plan_name, category, sum_insured,
               premium, status, nominee_json, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (policy_id, number, user.id, quote["quote_id"], quote["plan_id"], quote["insurer"], quote["plan_name"],
             quote["category"], quote["sum_insured"], quote["total_premium"], "PENDING_PAYMENT",
             body.nominee.model_dump_json(), json.dumps(quote["details"]), int(time.time())),
        )
        row = conn.execute(POLICY_BY_ID, (policy_id,)).fetchone()
    log(SERVICE, "info", "policy created", policyId=policy_id, userId=user.id)
    return _out(row)


@app.get("/policies")
def list_policies(all_: bool = Query(default=False, alias="all"), user: CurrentUser = Depends(require_user)):
    with db.connect(DB, SCHEMA) as conn:
        if all_ and is_staff(user):
            rows = conn.execute("SELECT * FROM policies ORDER BY created_at DESC LIMIT 500").fetchall()
        else:
            rows = conn.execute("SELECT * FROM policies WHERE user_id = ? ORDER BY created_at DESC", (user.id,)).fetchall()
    return {"items": [_out(r) for r in rows]}


@app.get("/policies/{policy_id}")
def get_policy(policy_id: str, user: CurrentUser = Depends(require_user)):
    with db.connect(DB, SCHEMA) as conn:
        return _out(_load_for(conn, policy_id, user))


@app.post("/policies/{policy_id}/activate")
def activate(policy_id: str, body: ActivateIn, request: Request, _svc: CurrentUser = Depends(require_roles("service"))):
    """Only payment-service may call this (role=service AND internal token)."""
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute(POLICY_BY_ID, (policy_id,)).fetchone()
        if row is None:
            raise HttpError(404, "policy_not_found")
        if row["status"] == "ACTIVE" and row["payment_id"] == body.payment_id:
            return _out(row)
        if row["status"] != "PENDING_PAYMENT":
            raise HttpError(409, "invalid_state", {"status": row["status"]})
        start = date.today()
        details = json.loads(row["details_json"])
        years = details.get("term_years", 1) if row["category"] == "life" else 1
        end = start + timedelta(days=details["days"]) if row["category"] == "travel" else _add_years(start, years) - timedelta(days=1)
        conn.execute("UPDATE policies SET status='ACTIVE', payment_id=?, start_date=?, end_date=? WHERE id=?",
                     (body.payment_id, start.isoformat(), end.isoformat(), policy_id))
        row = conn.execute(POLICY_BY_ID, (policy_id,)).fetchone()
    notify(row["user_id"], "Policy issued", f"Your policy {row['policy_number']} ({row['plan_name']}) is now active until {row['end_date']}.",
           request.state.request_id)
    return _out(row)


@app.post("/policies/{policy_id}/cancel")
def cancel(policy_id: str, request: Request, user: CurrentUser = Depends(require_user)):
    with db.connect(DB, SCHEMA) as conn:
        p = _load_for(conn, policy_id, user)
        if p["status"] == "ACTIVE":
            started = date.fromisoformat(p["start_date"])
            if (date.today() - started).days > FREE_LOOK_DAYS and user.role != "admin":
                raise HttpError(409, "free_look_period_over")
        elif p["status"] != "PENDING_PAYMENT":
            raise HttpError(409, "invalid_state", {"status": p["status"]})
        conn.execute("UPDATE policies SET status='CANCELLED' WHERE id=?", (policy_id,))
        row = conn.execute(POLICY_BY_ID, (policy_id,)).fetchone()
    notify(row["user_id"], "Policy cancelled", f"Policy {row['policy_number']} has been cancelled.", request.state.request_id)
    return _out(row)
