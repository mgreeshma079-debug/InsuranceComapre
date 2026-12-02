"""Tiny sqlite helper. One DB file per service (database-per-service pattern)."""
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

_schema_applied: set[str] = set()


def db_path(service_dir: str) -> str:
    env = os.getenv("DB_PATH")
    if env:
        return env
    data = Path(service_dir) / "data"
    data.mkdir(parents=True, exist_ok=True)
    return str(data / "db.sqlite")


@contextmanager
def connect(path: str, schema: str = ""):
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        if schema and path not in _schema_applied:
            conn.executescript(schema)
            _schema_applied.add(path)
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def reset_schema_cache() -> None:
    _schema_applied.clear()


def row_to_dict(row) -> dict:
    return dict(row) if row is not None else None
