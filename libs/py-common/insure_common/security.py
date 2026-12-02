"""Internal authentication + RBAC for FastAPI services.

The gateway verifies the end-user JWT and forwards identity in x-user-* headers together with
x-internal-token. Services MUST only trust those headers after the token check below.
"""
import hmac
import os
from dataclasses import dataclass
from typing import Optional

from fastapi import Depends, Header

from .app import HttpError


@dataclass(frozen=True)
class CurrentUser:
    id: str
    email: str
    role: str


SERVICE_IDENTITY = lambda name: CurrentUser(id=f"svc-{name}", email="", role="service")  # noqa: E731


def internal_auth(
    x_internal_token: Optional[str] = Header(default=None),
    x_user_id: Optional[str] = Header(default=None),
    x_user_email: Optional[str] = Header(default=None),
    x_user_role: Optional[str] = Header(default=None),
) -> Optional[CurrentUser]:
    expected = os.getenv("INTERNAL_SERVICE_TOKEN")
    if not expected:
        raise HttpError(500, "service_misconfigured")
    if not x_internal_token or not hmac.compare_digest(x_internal_token.encode(), expected.encode()):
        raise HttpError(401, "unauthenticated")
    if not x_user_id:
        return None
    return CurrentUser(id=x_user_id, email=x_user_email or "", role=x_user_role or "customer")


def require_user(user: Optional[CurrentUser] = Depends(internal_auth)) -> CurrentUser:
    if user is None:
        raise HttpError(401, "login_required")
    return user


def require_roles(*roles: str):
    def checker(user: CurrentUser = Depends(require_user)) -> CurrentUser:
        if user.role not in roles:
            raise HttpError(403, "forbidden")
        return user

    return checker


def is_staff(user: Optional[CurrentUser]) -> bool:
    return bool(user) and user.role in ("admin", "agent", "service")
