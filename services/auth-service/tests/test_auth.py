import uuid

import jwt

from app.main import AUDIENCE, ISSUER, keys
from conftest import INTERNAL


def _email():
    return f"user-{uuid.uuid4().hex[:8]}@example.com"


def _register(client, email=None, password="Secret123"):
    return client.post("/register", headers=INTERNAL,
                       json={"email": email or _email(), "password": password, "full_name": "Test User"})


def test_health_is_public(client):
    assert client.get("/health").json()["status"] == "ok"


def test_rejects_calls_without_internal_token(client):
    r = client.post("/login", json={"email": "a@b.co", "password": "x"})
    assert r.status_code == 401
    assert r.json()["error"] == "unauthenticated"


def test_register_issues_rs256_token_verifiable_with_jwks(client):
    r = _register(client)
    assert r.status_code == 201
    body = r.json()
    assert body["user"]["role"] == "customer"
    assert "password_hash" not in body["user"]
    header = jwt.get_unverified_header(body["access_token"])
    assert header["alg"] == "RS256"
    assert header["kid"] == client.get("/.well-known/jwks.json").json()["keys"][0]["kid"]
    claims = keys.decode(body["access_token"], ISSUER, AUDIENCE)
    assert claims["sub"] == body["user"]["id"]
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie


def test_cannot_self_register_as_admin(client):
    r = client.post("/register", headers=INTERNAL,
                    json={"email": _email(), "password": "Secret123", "full_name": "Evil", "role": "admin"})
    assert r.status_code == 422  # extra fields forbidden


def test_weak_password_rejected(client):
    assert _register(client, password="password").status_code == 422


def test_duplicate_email(client):
    email = _email()
    assert _register(client, email).status_code == 201
    assert _register(client, email).status_code == 409


def test_login_and_lockout(client):
    email = _email()
    _register(client, email)
    ok = client.post("/login", headers=INTERNAL, json={"email": email, "password": "Secret123"})
    assert ok.status_code == 200
    for _ in range(5):
        assert client.post("/login", headers=INTERNAL, json={"email": email, "password": "wrong999"}).status_code == 401
    locked = client.post("/login", headers=INTERNAL, json={"email": email, "password": "Secret123"})
    assert locked.status_code == 423


def test_unknown_email_same_error_as_wrong_password(client):
    r = client.post("/login", headers=INTERNAL, json={"email": _email(), "password": "Secret123"})
    assert r.status_code == 401 and r.json()["error"] == "invalid_credentials"


def test_refresh_rotation_and_reuse_detection(client):
    r = _register(client)
    first = r.cookies.get("ic_refresh")
    r2 = client.post("/refresh", headers={**INTERNAL, "cookie": f"ic_refresh={first}"})
    assert r2.status_code == 200
    second = r2.cookies.get("ic_refresh")
    assert second and second != first
    # replaying the old token revokes the whole family
    assert client.post("/refresh", headers={**INTERNAL, "cookie": f"ic_refresh={first}"}).status_code == 401
    assert client.post("/refresh", headers={**INTERNAL, "cookie": f"ic_refresh={second}"}).status_code == 401


def test_admin_only_user_listing(client):
    user = _register(client).json()["user"]
    as_customer = {**INTERNAL, "x-user-id": user["id"], "x-user-role": "customer"}
    assert client.get("/users", headers=as_customer).status_code == 403
    as_admin = {**INTERNAL, "x-user-id": "admin-1", "x-user-role": "admin"}
    assert client.get("/users", headers=as_admin).status_code == 200


def test_bootstrap_admin_can_login(client):
    r = client.post("/login", headers=INTERNAL, json={"email": "admin@test.local", "password": "AdminPass123"})
    assert r.status_code == 200 and r.json()["user"]["role"] == "admin"
