import json
import logging
import os
import sys
import time
import uuid
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

_REDACT = ("password", "token", "authorization", "cvv", "card", "pan", "secret")


class HttpError(Exception):
    def __init__(self, status: int, code: str, details=None):
        super().__init__(code)
        self.status = status
        self.code = code
        self.details = details


def _logger(name: str) -> logging.Logger:
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(logging.Formatter("%(message)s"))
        logger.addHandler(handler)
        logger.setLevel(logging.CRITICAL if os.getenv("LOG_SILENT") == "1" else logging.INFO)
        logger.propagate = False
    return logger


def log(name: str, level: str, msg: str, **extra):
    safe = {k: ("[redacted]" if any(r in k.lower() for r in _REDACT) else v) for k, v in extra.items()}
    _logger(name).log(
        getattr(logging, level.upper(), logging.INFO),
        json.dumps({"ts": datetime.now(timezone.utc).isoformat(), "service": name, "level": level, "msg": msg, **safe}, default=str),
    )


def create_app(name: str, **kwargs) -> FastAPI:
    # Interactive docs are handy locally but should not be exposed in prod.
    show_docs = os.getenv("ENABLE_DOCS", "true").lower() == "true"
    app = FastAPI(
        title=name,
        docs_url="/docs" if show_docs else None,
        redoc_url=None,
        openapi_url="/openapi.json" if show_docs else None,
        **kwargs,
    )

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        request_id = request.headers.get("x-request-id") or str(uuid.uuid4())
        request.state.request_id = request_id
        start = time.perf_counter()
        response = await call_next(request)
        response.headers["x-request-id"] = request_id
        response.headers["x-content-type-options"] = "nosniff"
        response.headers["x-frame-options"] = "DENY"
        response.headers["cache-control"] = "no-store"
        log(name, "info", "request", method=request.method, path=request.url.path,
            status=response.status_code, ms=round((time.perf_counter() - start) * 1000, 1), requestId=request_id)
        return response

    @app.exception_handler(HttpError)
    async def http_error_handler(_request: Request, exc: HttpError):
        body = {"error": exc.code}
        if exc.details is not None:
            body["details"] = exc.details
        return JSONResponse(status_code=exc.status, content=body)

    @app.exception_handler(RequestValidationError)
    async def validation_handler(_request: Request, exc: RequestValidationError):
        details = [{"path": ".".join(str(p) for p in e["loc"][1:]), "message": e["msg"]} for e in exc.errors()]
        return JSONResponse(status_code=422, content={"error": "validation_failed", "details": details})

    @app.exception_handler(Exception)
    async def unhandled(request: Request, exc: Exception):
        log(name, "error", str(exc), requestId=getattr(request.state, "request_id", None), type=type(exc).__name__)
        return JSONResponse(status_code=500, content={"error": "internal_error"})

    @app.get("/health", include_in_schema=False)
    def health():
        return {"status": "ok", "service": name}

    return app
