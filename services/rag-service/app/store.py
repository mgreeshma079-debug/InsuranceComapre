"""rag-service storage: documents, chunks, FTS5 keyword index and embedding vectors in the service's own SQLite DB.

Vectors are stored L2-normalised as float32 blobs, so cosine similarity is a dot product. For a few thousand
chunks a brute-force scan in Python is fast enough; swap this module for Azure AI Search when the corpus grows.
"""
import hashlib
import math
import re
import time
import uuid
from array import array
from pathlib import Path
from typing import Iterable, Optional

from insure_common import db
from insure_common.guardrails import GUARDRAIL_SCHEMA

DB = db.db_path(str(Path(__file__).resolve().parent.parent))

SCHEMA = """
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  category TEXT,
  plan_id TEXT,
  insurer TEXT,
  visibility TEXT NOT NULL CHECK (visibility IN ('public','internal')),
  status TEXT NOT NULL CHECK (status IN ('active','superseded','deleted')),
  version INTEGER NOT NULL,
  source TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  chunk_count INTEGER NOT NULL,
  embed_model TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_key ON documents(title, plan_id, status);
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL REFERENCES documents(id),
  ord INTEGER NOT NULL,
  section TEXT NOT NULL,
  text TEXT NOT NULL,
  category TEXT,
  plan_id TEXT,
  visibility TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  embedding BLOB NOT NULL,
  embed_model TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunks_filter ON chunks(active, visibility, category, plan_id);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, section, title, chunk_id UNINDEXED, tokenize='porter unicode61');
CREATE TABLE IF NOT EXISTS ask_audit (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  role TEXT,
  question TEXT NOT NULL,
  plan_id TEXT,
  policy_id TEXT,
  chunk_ids TEXT NOT NULL,
  model TEXT,
  grounded INTEGER NOT NULL,
  money_removed INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  latency_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  ask_id TEXT NOT NULL REFERENCES ask_audit(id),
  user_id TEXT,
  helpful INTEGER NOT NULL,
  comment TEXT,
  created_at INTEGER NOT NULL
);
"""


def connect():
    return db.connect(DB, SCHEMA + GUARDRAIL_SCHEMA)


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _pack(vec: list[float]) -> bytes:
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return array("f", (v / norm for v in vec)).tobytes()


def _unpack(blob: bytes) -> array:
    a = array("f")
    a.frombytes(blob)
    return a


# ---- writes -------------------------------------------------------------------------------------
def find_duplicate(conn, chash: str) -> Optional[dict]:
    row = conn.execute("SELECT * FROM documents WHERE content_hash = ? AND status = 'active'", (chash,)).fetchone()
    return dict(row) if row else None


def save_document(conn, meta: dict, chunks: list[dict], vectors: list[list[float]], embed_model: str,
                  created_by: str, source: str, chash: str) -> dict:
    """Insert a document version. A previous active version with the same title + plan is superseded (kept for audit)."""
    prev = conn.execute(
        "SELECT id, version FROM documents WHERE title = ? AND IFNULL(plan_id,'') = IFNULL(?, '') AND status = 'active'",
        (meta["title"], meta.get("plan_id")),
    ).fetchall()
    version = max([p["version"] for p in prev], default=0) + 1
    for p in prev:
        _deactivate(conn, p["id"], "superseded")

    doc_id = str(uuid.uuid4())
    conn.execute(
        """INSERT INTO documents (id, title, doc_type, category, plan_id, insurer, visibility, status, version, source,
           content_hash, chunk_count, embed_model, created_by, created_at) VALUES (?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?)""",
        (doc_id, meta["title"], meta["doc_type"], meta.get("category"), meta.get("plan_id"), meta.get("insurer"),
         meta["visibility"], version, source, chash, len(chunks), embed_model, created_by, int(time.time())),
    )
    for i, (chunk, vec) in enumerate(zip(chunks, vectors)):
        cur = conn.execute(
            """INSERT INTO chunks (doc_id, ord, section, text, category, plan_id, visibility, embedding, embed_model)
               VALUES (?,?,?,?,?,?,?,?,?)""",
            (doc_id, i, chunk["section"], chunk["text"], meta.get("category"), meta.get("plan_id"), meta["visibility"],
             _pack(vec), embed_model),
        )
        conn.execute("INSERT INTO chunks_fts (text, section, title, chunk_id) VALUES (?,?,?,?)",
                     (chunk["text"], chunk["section"], meta["title"], cur.lastrowid))
    return dict(conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone())


def _deactivate(conn, doc_id: str, status: str) -> None:
    conn.execute("UPDATE documents SET status = ? WHERE id = ?", (status, doc_id))
    ids = [r[0] for r in conn.execute("SELECT id FROM chunks WHERE doc_id = ?", (doc_id,))]
    conn.execute("UPDATE chunks SET active = 0 WHERE doc_id = ?", (doc_id,))
    conn.executemany("DELETE FROM chunks_fts WHERE chunk_id = ?", [(i,) for i in ids])


def delete_document(conn, doc_id: str) -> bool:
    row = conn.execute("SELECT status FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if row is None or row["status"] == "deleted":
        return False
    _deactivate(conn, doc_id, "deleted")
    return True


# ---- reads --------------------------------------------------------------------------------------
def _filter_sql(visibility: Iterable[str], category: Optional[str], plan_id: Optional[str], alias: str = "c") -> tuple[str, list]:
    vis = list(visibility)
    sql = f"{alias}.active = 1 AND {alias}.visibility IN ({','.join('?' * len(vis))})"
    args: list = [*vis]
    if category:
        sql += f" AND ({alias}.category = ? OR {alias}.category IS NULL)"
        args.append(category)
    if plan_id:
        # The plan's own wording plus documents that apply to every plan (claims guide, FAQs).
        sql += f" AND ({alias}.plan_id = ? OR {alias}.plan_id IS NULL)"
        args.append(plan_id)
    return sql, args


_WORD = re.compile(r"[A-Za-z0-9]{2,}")
_STOP = {"the", "is", "are", "and", "or", "of", "to", "in", "for", "my", "me", "what", "does", "do", "how", "can",
         "will", "this", "that", "with", "an", "be", "it", "on", "if", "am", "was", "any", "there", "which", "about"}


def keyword_search(conn, query: str, visibility, category, plan_id, limit: int = 20) -> list[int]:
    terms = [w.lower() for w in _WORD.findall(query) if w.lower() not in _STOP][:24]
    if not terms:
        return []
    fts_query = " OR ".join(f'"{t}"' for t in terms)  # quoted terms: user text can never inject FTS syntax
    where, args = _filter_sql(visibility, category, plan_id)
    rows = conn.execute(
        f"""SELECT c.id FROM chunks_fts f JOIN chunks c ON c.id = f.chunk_id
            WHERE chunks_fts MATCH ? AND {where} ORDER BY bm25(chunks_fts) LIMIT ?""",
        [fts_query, *args, limit],
    ).fetchall()
    return [r[0] for r in rows]


def vector_search(conn, qvec: list[float], embed_model: str, visibility, category, plan_id, limit: int = 20) -> list[int]:
    q = _unpack(_pack(qvec))
    where, args = _filter_sql(visibility, category, plan_id)
    rows = conn.execute(f"SELECT c.id, c.embedding FROM chunks c WHERE {where} AND c.embed_model = ?", [*args, embed_model])
    scored = []
    for cid, blob in rows:
        v = _unpack(blob)
        if len(v) != len(q):
            continue
        scored.append((sum(a * b for a, b in zip(q, v)), cid))
    scored.sort(reverse=True)
    return [cid for _, cid in scored[:limit]]


def rrf_merge(*rankings: list[int], k: int = 60, top: int = 6) -> list[int]:
    """Reciprocal-rank fusion: robust way to combine keyword and vector rankings without score calibration."""
    scores: dict[int, float] = {}
    for ranking in rankings:
        for rank, cid in enumerate(ranking):
            scores[cid] = scores.get(cid, 0.0) + 1.0 / (k + rank + 1)
    return [cid for cid, _ in sorted(scores.items(), key=lambda kv: kv[1], reverse=True)[:top]]


def load_chunks(conn, ids: list[int]) -> list[dict]:
    if not ids:
        return []
    rows = conn.execute(
        f"""SELECT c.id, c.section, c.text, c.plan_id, c.category, d.id AS doc_id, d.title, d.doc_type, d.insurer, d.version
            FROM chunks c JOIN documents d ON d.id = c.doc_id WHERE c.id IN ({','.join('?' * len(ids))})""",
        ids,
    ).fetchall()
    by_id = {r["id"]: dict(r) for r in rows}
    return [by_id[i] for i in ids if i in by_id]
