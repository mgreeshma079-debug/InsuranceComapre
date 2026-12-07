# syntax=docker/dockerfile:1
# auth-service (FastAPI). Build from the REPO ROOT so the shared lib is in the build context:
#   docker build -f services/auth-service/Dockerfile -t <dockerhub-user>/insurecompare-auth-service .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONPATH=/app/libs/py-common \
    PORT=8001

WORKDIR /app/services/auth-service

# Dependencies first, so code edits don't invalidate the pip layer.
COPY services/auth-service/requirements.txt ./
RUN pip install -r requirements.txt

COPY libs/py-common /app/libs/py-common
COPY services/auth-service/app ./app

# Run as non-root. data/ (SQLite) and keys/ (RSA signing keys, generated on first start) are mounted as volumes by docker-compose.yml.
RUN useradd --system --uid 10001 --no-create-home appuser \
 && mkdir -p data keys && chown appuser:appuser data keys
USER appuser

EXPOSE 8001
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/health', timeout=2)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001", "--no-access-log"]
