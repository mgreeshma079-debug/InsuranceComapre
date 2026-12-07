import os
from typing import Any, Optional

import httpx

from .app import HttpError
from .security import CurrentUser


def call_service(base_url: str, path: str, method: str = "GET", json: Any = None,
                 user: Optional[CurrentUser] = None, request_id: Optional[str] = None, timeout: float = 5.0) -> dict:
    """Synchronous service-to-service call carrying the internal token and (optionally) a user identity."""
    headers = {"x-internal-token": os.getenv("INTERNAL_SERVICE_TOKEN", "")}
    if request_id:
        headers["x-request-id"] = request_id
    if user:
        headers.update({"x-user-id": user.id, "x-user-email": user.email, "x-user-role": user.role})
    try:
        resp = httpx.request(method, base_url + path, json=json, headers=headers, timeout=timeout)
    except httpx.HTTPError as exc:
        raise HttpError(503, "upstream_unavailable", {"upstream": base_url}) from exc
    try:
        data = resp.json()
    except ValueError:
        data = {}
    if resp.status_code >= 400:
        status = 502 if resp.status_code >= 500 else resp.status_code
        raise HttpError(status, data.get("error", "upstream_error"), data.get("details"))
    return data


def notify(user_id: str, subject: str, body: str, request_id: Optional[str] = None) -> None:
    """Best-effort notification - never fails the business operation."""
    try:
        call_service(os.getenv("NOTIFICATION_URL", "http://127.0.0.1:8104"), "/notifications", "POST",
                     {"user_id": user_id, "subject": subject, "body": body},
                     user=CurrentUser(id="svc-notify-client", email="", role="service"), request_id=request_id)
    except HttpError:
        pass
