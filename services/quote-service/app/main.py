"""quote-service: prices a risk against every matching plan in the catalog and stores tamper-proof quotes."""
import json
import os
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import Depends, Request

from insure_common import SERVICE_IDENTITY, CurrentUser, HttpError, call_service, create_app, db, internal_auth, is_staff

from .pricing import QuoteDetails, price

SERVICE = "quote-service"
DB = db.db_path(str(Path(__file__).resolve().parent.parent))
CATALOG_URL = os.getenv("CATALOG_URL", "http://127.0.0.1:8102")
QUOTE_TTL = 30 * 60

SCHEMA = """
CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  user_id TEXT,
  category TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  insurer TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  base_premium REAL NOT NULL,
  gst REAL NOT NULL,
  total_premium REAL NOT NULL,
  sum_insured INTEGER NOT NULL,
  details_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quotes_request ON quotes(request_id);
"""

app = create_app(SERVICE)


def _fetch_plans(category: str, request_id: str) -> list[dict]:
    data = call_service(CATALOG_URL, f"/plans?category={category}", user=SERVICE_IDENTITY(SERVICE), request_id=request_id)
    return data.get("items", [])


@app.post("/quotes", status_code=201)
def create_quotes(details: QuoteDetails, request: Request, user: Optional[CurrentUser] = Depends(internal_auth)):
    plans = _fetch_plans(details.category, request.state.request_id)
    now = int(time.time())
    request_id = str(uuid.uuid4())
    results = []
    with db.connect(DB, SCHEMA) as conn:
        for plan in plans:
            premium = price(plan, details)
            if premium is None:
                continue
            quote_id = str(uuid.uuid4())
            conn.execute(
                """INSERT INTO quotes (id, request_id, user_id, category, plan_id, insurer, plan_name, base_premium, gst,
                   total_premium, sum_insured, details_json, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (quote_id, request_id, user.id if user else None, details.category, plan["id"], plan["insurer"], plan["name"],
                 premium["base_premium"], premium["gst"], premium["total_premium"], premium["sum_insured"],
                 details.model_dump_json(), now, now + QUOTE_TTL),
            )
            results.append({
                "quote_id": quote_id, "plan_id": plan["id"], "insurer": plan["insurer"], "plan_name": plan["name"],
                "features": plan.get("features", []), "claim_settlement_ratio": plan.get("claim_settlement_ratio"),
                "rating": plan.get("rating"), **premium,
            })
    results.sort(key=lambda q: q["total_premium"])
    return {"request_id": request_id, "category": details.category, "expires_at": now + QUOTE_TTL, "quotes": results}


@app.get("/quotes/{quote_id}")
def get_quote(quote_id: str, user: Optional[CurrentUser] = Depends(internal_auth)):
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute("SELECT * FROM quotes WHERE id = ?", (quote_id,)).fetchone()
    if row is None:
        raise HttpError(404, "quote_not_found")
    q = dict(row)
    # Quotes created while logged in belong to that user; anonymous quotes are capability URLs (unguessable UUID).
    if q["user_id"] and not is_staff(user) and (user is None or user.id != q["user_id"]):
        raise HttpError(404, "quote_not_found")
    q["details"] = json.loads(q.pop("details_json"))
    q["expired"] = q["expires_at"] < int(time.time())
    q["quote_id"] = q.pop("id")
    return q
