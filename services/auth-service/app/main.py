"""auth-service: identity provider. Issues RS256 access tokens, rotating refresh tokens (httpOnly cookie), JWKS."""
import os
import re
import secrets
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal, Optional

from fastapi import Cookie, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from insure_common import CurrentUser, HttpError, create_app, db, internal_auth, log, notify, require_roles, require_user

from .crypto import DUMMY_HASH, KeyStore, hash_password, hash_token, verify_password

SERVICE = "auth-service"
SERVICE_DIR = Path(__file__).resolve().parent.parent
DB = db.db_path(str(SERVICE_DIR))
ISSUER = os.getenv("JWT_ISSUER", "insure-auth")
AUDIENCE = os.getenv("JWT_AUDIENCE", "insure-api")
ACCESS_TTL = int(os.getenv("ACCESS_TOKEN_TTL_SECONDS", "900"))
REFRESH_TTL = int(os.getenv("REFRESH_TOKEN_TTL_SECONDS", "604800"))
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"
REFRESH_COOKIE = "ic_refresh"
MAX_FAILED = 5
USER_BY_ID = "SELECT * FROM users WHERE id = ?"
LOCK_SECONDS = 15 * 60

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','agent','admin')),
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);
"""

keys = KeyStore(os.getenv("JWT_KEY_DIR", str(SERVICE_DIR / "keys")))


@asynccontextmanager
async def lifespan(_app):
    bootstrap_accounts()
    yield


app = create_app(SERVICE, lifespan=lifespan)

EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[A-Za-z]{2,}$")


class RegisterIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=2, max_length=100)
    phone: Optional[str] = Field(default=None, pattern=r"^\+?[0-9]{10,13}$")

    @field_validator("email")
    @classmethod
    def valid_email(cls, v: str) -> str:
        if not EMAIL_RE.match(v):
            raise ValueError("invalid email")
        return v.lower()

    @field_validator("password")
    @classmethod
    def strong_password(cls, v: str) -> str:
        if not (re.search(r"[A-Za-z]", v) and re.search(r"\d", v)):
            raise ValueError("password must contain letters and digits")
        return v


class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    email: str = Field(max_length=254)
    password: str = Field(max_length=128)


class RoleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["customer", "agent", "admin"]


def _public(user) -> dict:
    return {"id": user["id"], "email": user["email"], "full_name": user["full_name"], "phone": user["phone"], "role": user["role"]}


def _create_user(conn, email: str, password: str, full_name: str, phone: Optional[str], role: str) -> dict:
    user_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO users (id, email, full_name, phone, password_hash, role, created_at) VALUES (?,?,?,?,?,?,?)",
        (user_id, email.lower(), full_name, phone, hash_password(password), role, int(time.time())),
    )
    return dict(conn.execute(USER_BY_ID, (user_id,)).fetchone())


def _issue_session(conn, response: Response, user: dict, family_id: Optional[str] = None) -> dict:
    refresh = secrets.token_urlsafe(48)
    conn.execute(
        "INSERT INTO refresh_tokens (token_hash, user_id, family_id, expires_at) VALUES (?,?,?,?)",
        (hash_token(refresh), user["id"], family_id or str(uuid.uuid4()), int(time.time()) + REFRESH_TTL),
    )
    response.set_cookie(REFRESH_COOKIE, refresh, max_age=REFRESH_TTL, httponly=True, secure=COOKIE_SECURE,
                        samesite="strict", path="/api/auth")
    return {
        "access_token": keys.issue_access_token(user, ACCESS_TTL, ISSUER, AUDIENCE),
        "token_type": "Bearer",
        "expires_in": ACCESS_TTL,
        "user": _public(user),
    }


def bootstrap_accounts():
    """Seed admin/agent from env so there is someone who can review claims locally."""
    with db.connect(DB, SCHEMA) as conn:
        for role, email_var, pw_var in (("admin", "ADMIN_EMAIL", "ADMIN_PASSWORD"), ("agent", "AGENT_EMAIL", "AGENT_PASSWORD")):
            email, password = os.getenv(email_var), os.getenv(pw_var)
            if not email or not password or password == "change-me":
                continue
            if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone() is None:
                _create_user(conn, email, password, f"Bootstrap {role.title()}", None, role)
                log(SERVICE, "info", "bootstrap account created", role=role)


@app.get("/.well-known/jwks.json")
def jwks():
    # Public keys only - deliberately reachable without the internal token so the gateway can fetch it.
    return keys.jwks()


@app.post("/register", status_code=201)
def register(body: RegisterIn, response: Response, request: Request, _=Depends(internal_auth)):
    with db.connect(DB, SCHEMA) as conn:
        if conn.execute("SELECT 1 FROM users WHERE email = ?", (body.email,)).fetchone():
            raise HttpError(409, "email_already_registered")
        user = _create_user(conn, body.email, body.password, body.full_name, body.phone, "customer")
        session = _issue_session(conn, response, user)
    notify(user["id"], "Welcome to InsureCompare", f"Hi {user['full_name']}, your account is ready.", request.state.request_id)
    return session


@app.post("/login")
def login(body: LoginIn, response: Response, _=Depends(internal_auth)):
    now = int(time.time())
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (body.email.lower(),)).fetchone()
        if row is None:
            verify_password(body.password, DUMMY_HASH)  # constant-ish timing
            raise HttpError(401, "invalid_credentials")
        user = dict(row)
        if user["locked_until"] > now:
            raise HttpError(423, "account_locked", {"retry_after_seconds": user["locked_until"] - now})
        if not verify_password(body.password, user["password_hash"]):
            failed = user["failed_attempts"] + 1
            locked_until = now + LOCK_SECONDS if failed >= MAX_FAILED else 0
            conn.execute("UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?",
                         (0 if locked_until else failed, locked_until, user["id"]))
            conn.commit()  # must persist even though we raise (db.connect rolls back on exceptions)
            log(SERVICE, "warning", "login failed", userId=user["id"], locked=bool(locked_until))
            raise HttpError(401, "invalid_credentials")
        conn.execute("UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE id = ?", (user["id"],))
        return _issue_session(conn, response, user)


@app.post("/refresh")
def refresh(response: Response, ic_refresh: Optional[str] = Cookie(default=None), _=Depends(internal_auth)):
    if not ic_refresh:
        raise HttpError(401, "no_session")
    now = int(time.time())
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute("SELECT * FROM refresh_tokens WHERE token_hash = ?", (hash_token(ic_refresh),)).fetchone()
        if row is None or row["expires_at"] < now:
            raise HttpError(401, "invalid_session")
        if row["revoked"]:
            # Reuse of a rotated token = likely theft. Kill the whole family.
            conn.execute("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?", (row["family_id"],))
            conn.commit()  # must persist even though we raise
            log(SERVICE, "warning", "refresh token reuse detected", userId=row["user_id"])
            raise HttpError(401, "invalid_session")
        conn.execute("UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?", (row["token_hash"],))
        user = dict(conn.execute(USER_BY_ID, (row["user_id"],)).fetchone())
        return _issue_session(conn, response, user, family_id=row["family_id"])


@app.post("/logout", status_code=204)
def logout(response: Response, ic_refresh: Optional[str] = Cookie(default=None), _=Depends(internal_auth)):
    if ic_refresh:
        with db.connect(DB, SCHEMA) as conn:
            row = conn.execute("SELECT family_id FROM refresh_tokens WHERE token_hash = ?", (hash_token(ic_refresh),)).fetchone()
            if row:
                conn.execute("UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?", (row["family_id"],))
    response.delete_cookie(REFRESH_COOKIE, path="/api/auth")
    response.status_code = 204
    return response


@app.get("/me")
def me(user: CurrentUser = Depends(require_user)):
    with db.connect(DB, SCHEMA) as conn:
        row = conn.execute(USER_BY_ID, (user.id,)).fetchone()
    if row is None:
        raise HttpError(404, "user_not_found")
    return _public(row)


@app.get("/users")
def list_users(_: CurrentUser = Depends(require_roles("admin"))):
    with db.connect(DB, SCHEMA) as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY created_at DESC LIMIT 200").fetchall()
    return {"items": [_public(r) for r in rows]}


@app.patch("/users/{user_id}/role")
def change_role(user_id: str, body: RoleIn, admin: CurrentUser = Depends(require_roles("admin"))):
    if user_id == admin.id:
        raise HttpError(400, "cannot_change_own_role")
    with db.connect(DB, SCHEMA) as conn:
        cur = conn.execute("UPDATE users SET role = ? WHERE id = ?", (body.role, user_id))
        if cur.rowcount == 0:
            raise HttpError(404, "user_not_found")
        conn.execute("UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?", (user_id,))  # force re-login
        row = conn.execute(USER_BY_ID, (user_id,)).fetchone()
    log(SERVICE, "info", "role changed", by=admin.id, target=user_id, role=body.role)
    return _public(row)
