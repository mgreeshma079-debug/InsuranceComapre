"""KYC gate used before buying a policy and before filing a claim.

KYC data is owned by user-service; other services ask it, AS the end user, for that user's status.
"""
import os
from typing import Optional

from .app import HttpError
from .clients import call_service
from .security import CurrentUser

USER_URL = os.getenv("USER_URL", "http://127.0.0.1:8101")


def kyc_status(user: CurrentUser, request_id: Optional[str] = None) -> str:
    return call_service(USER_URL, "/me", user=user, request_id=request_id).get("kyc_status") or "PENDING"


def ensure_verified(status: str) -> None:
    """403 kyc_required unless the status is VERIFIED. The UI sends the customer to My account -> Profile."""
    if status != "VERIFIED":
        raise HttpError(403, "kyc_required", {"kyc_status": status})
