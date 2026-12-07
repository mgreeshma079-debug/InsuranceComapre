"""Claim document intake: base64 decode, PDF validation and text extraction.

Only text-based PDFs are supported. Scanned (image-only) PDFs have no extractable text and are rejected with a clear
error instead of being sent to the model.
"""
import base64
import binascii
import hashlib
import io
import logging
import os
import re

from pypdf import PdfReader
from pypdf.errors import PdfReadError

from insure_common import HttpError

MAX_BYTES = int(os.getenv("CLAIM_DOC_MAX_MB", "5")) * 1024 * 1024
MAX_PAGES = 30
MIN_TEXT_CHARS = 40
MAX_TEXT_CHARS = 12_000  # what the model sees; enough for bills and summaries, bounded token cost

logging.getLogger("pypdf").setLevel(logging.ERROR)  # malformed-PDF warnings would otherwise flood the JSON logs

_SAFE_NAME = re.compile(r"[^A-Za-z0-9._ -]+")


def safe_filename(name: str) -> str:
    base = _SAFE_NAME.sub("_", name.replace("\\", "/").rsplit("/", 1)[-1]).strip(" .") or "document"
    return base if base.lower().endswith(".pdf") else f"{base}.pdf"


def decode_pdf(content_base64: str) -> bytes:
    try:
        data = base64.b64decode(content_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HttpError(422, "invalid_file_encoding") from exc
    if not data:
        raise HttpError(422, "empty_file")
    if len(data) > MAX_BYTES:
        raise HttpError(413, "file_too_large", {"max_mb": MAX_BYTES // (1024 * 1024)})
    if not data.startswith(b"%PDF-"):
        raise HttpError(415, "pdf_required")
    return data


def extract_text(data: bytes) -> tuple[str, int]:
    """Returns (text, page_count). Raises 422 for encrypted, broken, oversized or image-only PDFs."""
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise HttpError(422, "pdf_encrypted")
        pages = len(reader.pages)
        if pages > MAX_PAGES:
            raise HttpError(422, "pdf_too_many_pages", {"max_pages": MAX_PAGES})
        parts = []
        for page in reader.pages:
            parts.append(page.extract_text() or "")
            if sum(len(p) for p in parts) > MAX_TEXT_CHARS * 2:
                break
    except HttpError:
        raise
    except (PdfReadError, ValueError, KeyError, TypeError, OSError) as exc:
        raise HttpError(422, "pdf_unreadable") from exc
    text = re.sub(r"[ \t]+", " ", "\n".join(parts)).strip()
    if len(text) < MIN_TEXT_CHARS:
        raise HttpError(422, "pdf_has_no_text")  # scanned image PDF: ask for the digital copy
    return text[:MAX_TEXT_CHARS], pages


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def text_fingerprint(text: str) -> str:
    """Hash of the normalised text: catches the same bill re-saved, re-exported or with a byte changed."""
    return hashlib.sha256(re.sub(r"\s+", " ", text.lower()).strip().encode("utf-8")).hexdigest()
