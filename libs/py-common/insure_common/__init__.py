"""Shared bootstrap for every FastAPI microservice (internal auth, RBAC, sqlite, service calls)."""
from .app import create_app, HttpError
from .security import CurrentUser, internal_auth, require_user, require_roles, is_staff, SERVICE_IDENTITY
from .clients import call_service, notify
from .app import log
from . import db

__all__ = [
    "create_app",
    "HttpError",
    "CurrentUser",
    "internal_auth",
    "require_user",
    "require_roles",
    "is_staff",
    "SERVICE_IDENTITY",
    "call_service",
    "notify",
    "log",
    "db",
]
