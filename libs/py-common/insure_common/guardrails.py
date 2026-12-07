"""Guardrails shared by the AI features.

- check_topic():   blocks clearly off-topic questions (coding, politics, medical/legal/investment advice, ...) before any
                   AI call. Questions that mention insurance are always allowed through.
- guard_output():  checks AI text before a user sees it: removes sentences that promise payment/approval or give
                   medical or legal advice, and masks personal numbers. Returns the cleaned text and the rules hit.
- record_event() / summary(): a per-service guardrail event log (table `guardrail_events` in the service's own DB),
                   shown to admins on the Staff page. Details are short codes, never personal data.
The same table shape is used by the Node services (libs/node-common), so the admin dashboard can merge them.
"""
import re
import time
import uuid
from typing import Optional

from .app import log
from .pii import mask_pii

GUARDRAIL_SCHEMA = """
CREATE TABLE IF NOT EXISTS guardrail_events (
  id TEXT PRIMARY KEY,
  service TEXT NOT NULL,
  rule TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warn','block')),
  user_id TEXT,
  ref TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guardrail_time ON guardrail_events(created_at);
"""

# ---- topic guard ---------------------------------------------------------------------------------
_INSURANCE = re.compile(
    r"\b(?:insur\w*|polic(?:y|ies)|premium|claims?|cover(?:ed|age)?|sum\s+insured|hospital\w*|cashless|waiting\s+period|"
    r"exclu\w+|deductible|co-?pay\w*|nominee|riders?|renew\w*|motor|car|bike|vehicle|travel|trip|health|life|term|maternity|"
    r"ambulance|room\s+rent|no\s+claim|ncb|idv|kyc|refund|free.?look|plans?|benefits?|death|accident\w*|theft|surgery|"
    r"treatment|opd|day.?care|pre.?existing|insurer|underwrit\w*|payout|settle\w*)\b",
    re.IGNORECASE,
)
_OFF_TOPIC = [
    ("coding", re.compile(r"\b(?:write|debug|fix|generate)\s+(?:me\s+)?(?:a\s+|some\s+|the\s+)?(?:code|program|script|function|app)\b"
                          r"|\b(?:python|javascript|java|sql|html|css)\s+(?:code|query|program|script)\b", re.I)),
    ("politics", re.compile(r"\b(?:election|prime\s+minister|political\s+party|vote\s+for|parliament|chief\s+minister)\b", re.I)),
    ("medical_advice", re.compile(r"\b(?:what|which)\s+(?:medicine|tablet|drug|dose|dosage)\b|\bshould\s+i\s+take\b|"
                                  r"\bdiagnos(?:e|is)\s+(?:me|my)\b|\bam\s+i\s+(?:sick|ill|pregnant)\b", re.I)),
    ("legal_advice", re.compile(r"\b(?:sue|lawsuit|legal\s+notice|court\s+case|file\s+a\s+case)\b", re.I)),
    ("investment", re.compile(r"\b(?:stock|share\s+price|crypto\w*|bitcoin|mutual\s+funds?|which\s+shares|trading\s+tips)\b", re.I)),
    ("entertainment", re.compile(r"\b(?:tell\s+me\s+a\s+joke|write\s+a\s+(?:poem|song|story)|movie\s+review|cricket\s+score)\b", re.I)),
]
OFF_TOPIC_REPLY = ("I can only help with insurance: plans, cover, premiums, policies and claims. "
                   "Please ask me something about your insurance.")


def check_topic(text: str) -> Optional[str]:
    """Returns the off-topic category, or None if the question may be about insurance."""
    if _INSURANCE.search(text):
        return None
    for category, pattern in _OFF_TOPIC:
        if pattern.search(text):
            return category
    return None


# ---- output safety guard --------------------------------------------------------------------------
_OUTPUT_RULES = [
    ("promise_of_payment", re.compile(
        r"\b(?:your|this|the)\s+claim\s+(?:will|shall)\s+(?:definitely\s+|certainly\s+|surely\s+)?be\s+(?:approved|paid|accepted|passed)\b"
        r"|\byou\s+(?:will|shall)\s+(?:definitely\s+|certainly\s+|surely\s+)?(?:get|receive|be\s+paid|be\s+reimbursed)\b"
        r"|\bguarantee(?:d|s)?\b[^.]{0,40}\b(?:approv\w*|payment|payout|reimburse\w*|settle\w*)", re.IGNORECASE)),
    ("medical_advice", re.compile(
        r"\byou\s+should\s+(?:take|start|stop|consume|increase|decrease)\b[^.]{0,40}\b(?:medicine|tablet|drug|dose|mg|injection)"
        r"|\b\d+(?:\.\d+)?\s?mg\b[^.]{0,30}\b(?:daily|twice|once|every)\b", re.IGNORECASE)),
    ("legal_advice", re.compile(
        r"\byou\s+(?:should|can|must)\s+(?:sue|take\s+legal\s+action|file\s+a\s+(?:case|lawsuit))\b", re.IGNORECASE)),
]
_SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")


def guard_output(text: str) -> tuple[str, list[str]]:
    """Cleans AI text for users. Returns (text, rules hit)."""
    if not text:
        return text, []
    hits: list[str] = []
    kept = []
    for sentence in _SENTENCE.split(text):
        rule = next((name for name, pattern in _OUTPUT_RULES if pattern.search(sentence)), None)
        if rule:
            hits.append(rule)
        elif sentence.strip():
            kept.append(sentence.strip())
    cleaned = " ".join(kept)
    masked = mask_pii(cleaned)
    if masked != cleaned:
        hits.append("pii_in_output")
    if hits and not masked:
        masked = "Please contact our claims team for details about your case."
    return masked, hits


# ---- event log -------------------------------------------------------------------------------------
def record_event(conn, service: str, rule: str, *, severity: str = "warn", user_id: Optional[str] = None,
                 ref: Optional[str] = None, detail: Optional[str] = None) -> None:
    """Stores one guardrail hit. `detail` must be a short code or count, never user text."""
    conn.execute("INSERT INTO guardrail_events (id, service, rule, severity, user_id, ref, detail, created_at) VALUES (?,?,?,?,?,?,?,?)",
                 (str(uuid.uuid4()), service, rule, severity, user_id, ref, (detail or "")[:200], int(time.time() * 1000)))
    log(service, "info", "guardrail", rule=rule, severity=severity, ref=ref)


def summary(conn, service: str, days: int = 30) -> dict:
    since = int((time.time() - days * 86400) * 1000)
    by_rule = [dict(r) for r in conn.execute(
        """SELECT rule, severity, COUNT(*) AS count FROM guardrail_events WHERE created_at >= ?
           GROUP BY rule, severity ORDER BY count DESC""", (since,))]
    recent = [dict(r) for r in conn.execute(
        """SELECT rule, severity, ref, detail, created_at FROM guardrail_events WHERE created_at >= ?
           ORDER BY created_at DESC LIMIT 50""", (since,))]
    return {"service": service, "since_days": days, "total": sum(r["count"] for r in by_rule), "by_rule": by_rule, "recent": recent}
