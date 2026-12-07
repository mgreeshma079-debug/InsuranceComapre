# syntax=docker/dockerfile:1
# policy-service (FastAPI). Build from the REPO ROOT so the shared lib is in the build context:
#   docker build -f services/policy-service/Dockerfile -t <dockerhub-user>/insurecompare-policy-service .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONPATH=/app/libs/py-common \
    PORT=8003

WORKDIR /app/services/policy-service

# Dependencies first, so code edits don't invalidate the pip layer.
COPY services/policy-service/requirements.txt ./
RUN pip install -r requirements.txt

COPY libs/py-common /app/libs/py-common
COPY services/policy-service/app ./app

# Run as non-root. data/ (SQLite) is mounted as volumes by docker-compose.yml.
RUN useradd --system --uid 10001 --no-create-home appuser \
 && mkdir -p data && chown appuser:appuser data
USER appuser

EXPOSE 8003
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8003/health', timeout=2)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8003", "--no-access-log"]
