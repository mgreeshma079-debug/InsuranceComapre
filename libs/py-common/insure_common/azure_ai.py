"""Thin client for Azure AI Foundry model deployments (chat completions + embeddings).

Shared by rag-service (retrieval + answers) and claims-service (claim document analysis).

Configuration comes only from environment variables (never hardcode keys):

  AZURE_AI_ENDPOINT          e.g. https://<resource>.openai.azure.com  or  https://<resource>.services.ai.azure.com
  AZURE_AI_API_KEY           key from the Foundry resource ("Keys and Endpoint")
  AZURE_AI_CHAT_DEPLOYMENT   deployment name of the chat model (e.g. gpt-4o-mini)
  AZURE_AI_EMBED_DEPLOYMENT  deployment name of the embedding model (e.g. text-embedding-3-small)
  AZURE_AI_API_STYLE         deployments (default, Azure OpenAI) | v1 (Azure OpenAI v1 API) | models (Foundry Models inference)
  AZURE_AI_API_VERSION       api-version for "deployments" style (default 2024-10-21) / "models" style (default 2024-05-01-preview)
  AZURE_AI_EMBED_ENDPOINT / AZURE_AI_EMBED_API_KEY   optional, if embeddings live on a different resource
  AZURE_AI_EMBED_DIMENSIONS  optional, request shorter vectors (text-embedding-3-* only)
  AZURE_AI_MAX_TOKENS_PARAM  max_completion_tokens (default for OpenAI styles) | max_tokens
  AZURE_AI_TEMPERATURE       optional; omitted by default because reasoning models reject it
"""
import os
import time
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlsplit

import httpx

RETRY_STATUSES = {408, 429, 500, 502, 503, 504}


class AzureAIError(Exception):
    def __init__(self, code: str, status: Optional[int] = None):
        super().__init__(code)
        self.code = code
        self.status = status


def _base(url: str) -> str:
    """Keep scheme + host only, so pasting a full 'Target URI' or project URL from the portal still works."""
    parts = urlsplit(url.strip())
    if not parts.scheme or not parts.netloc:
        raise AzureAIError("ai_endpoint_invalid")
    return f"{parts.scheme}://{parts.netloc}"


@dataclass(frozen=True)
class AzureConfig:
    endpoint: str
    api_key: str
    chat_deployment: str
    embed_deployment: str
    style: str
    api_version: str
    embed_endpoint: str
    embed_api_key: str
    embed_dimensions: Optional[int]
    max_tokens_param: str
    temperature: Optional[float]

    @staticmethod
    def from_env() -> "AzureConfig":
        style = os.getenv("AZURE_AI_API_STYLE", "deployments").strip().lower()
        if style not in ("deployments", "v1", "models"):
            raise AzureAIError("ai_api_style_invalid")
        default_version = "2024-05-01-preview" if style == "models" else "2024-10-21"
        dims = os.getenv("AZURE_AI_EMBED_DIMENSIONS", "").strip()
        temp = os.getenv("AZURE_AI_TEMPERATURE", "").strip()
        return AzureConfig(
            endpoint=os.getenv("AZURE_AI_ENDPOINT", "").strip(),
            api_key=os.getenv("AZURE_AI_API_KEY", "").strip(),
            chat_deployment=os.getenv("AZURE_AI_CHAT_DEPLOYMENT", "").strip(),
            embed_deployment=os.getenv("AZURE_AI_EMBED_DEPLOYMENT", "").strip(),
            style=style,
            api_version=os.getenv("AZURE_AI_API_VERSION", "").strip() or default_version,
            embed_endpoint=os.getenv("AZURE_AI_EMBED_ENDPOINT", "").strip(),
            embed_api_key=os.getenv("AZURE_AI_EMBED_API_KEY", "").strip(),
            embed_dimensions=int(dims) if dims else None,
            max_tokens_param=os.getenv("AZURE_AI_MAX_TOKENS_PARAM", "").strip()
            or ("max_tokens" if style == "models" else "max_completion_tokens"),
            temperature=float(temp) if temp else None,
        )

    @property
    def configured(self) -> bool:
        return bool(self.endpoint and self.api_key and self.chat_deployment and self.embed_deployment)

    def missing(self) -> list[str]:
        pairs = [("AZURE_AI_ENDPOINT", self.endpoint), ("AZURE_AI_API_KEY", self.api_key),
                 ("AZURE_AI_CHAT_DEPLOYMENT", self.chat_deployment), ("AZURE_AI_EMBED_DEPLOYMENT", self.embed_deployment)]
        return [name for name, value in pairs if not value]


class AzureAIClient:
    def __init__(self, cfg: Optional[AzureConfig] = None, timeout: float = 45.0, max_retries: int = 3):
        self.cfg = cfg or AzureConfig.from_env()
        self.timeout = timeout
        self.max_retries = max_retries

    # ---- URL building -------------------------------------------------------------------------
    def _url(self, kind: str, deployment: str, endpoint: str) -> tuple[str, dict, bool]:
        """Returns (url, query params, whether the body must carry 'model')."""
        base = _base(endpoint)
        op = "chat/completions" if kind == "chat" else "embeddings"
        if self.cfg.style == "deployments":
            return f"{base}/openai/deployments/{deployment}/{op}", {"api-version": self.cfg.api_version}, False
        if self.cfg.style == "v1":
            return f"{base}/openai/v1/{op}", {}, True
        return f"{base}/models/{op}", {"api-version": self.cfg.api_version}, True

    def _post(self, url: str, params: dict, body: dict, api_key: str) -> dict:
        headers = {"api-key": api_key, "content-type": "application/json"}
        delay = 1.0
        for attempt in range(self.max_retries + 1):
            try:
                resp = httpx.post(url, params=params, json=body, headers=headers, timeout=self.timeout)
            except httpx.HTTPError as exc:
                if attempt == self.max_retries:
                    raise AzureAIError("ai_unreachable") from exc
                time.sleep(delay)
                delay *= 2
                continue
            if resp.status_code in RETRY_STATUSES and attempt < self.max_retries:
                retry_after = resp.headers.get("retry-after")
                time.sleep(min(float(retry_after), 20.0) if retry_after and retry_after.isdigit() else delay)
                delay *= 2
                continue
            if resp.status_code in (401, 403):
                raise AzureAIError("ai_auth_failed", resp.status_code)
            if resp.status_code == 404:
                raise AzureAIError("ai_deployment_not_found", resp.status_code)
            if resp.status_code == 400:
                # Typically content-filter or a parameter the model does not accept. The body is not logged:
                # it can echo the prompt, which may contain user text.
                code = "ai_content_filtered" if "content_filter" in resp.text else "ai_bad_request"
                raise AzureAIError(code, 400)
            if resp.status_code >= 400:
                raise AzureAIError("ai_upstream_error", resp.status_code)
            return resp.json()
        raise AzureAIError("ai_upstream_error")

    # ---- public API ---------------------------------------------------------------------------
    @property
    def chat_model(self) -> str:
        return self.cfg.chat_deployment

    @property
    def embed_model(self) -> str:
        return self.cfg.embed_deployment + (f"@{self.cfg.embed_dimensions}" if self.cfg.embed_dimensions else "")

    def chat(self, messages: list[dict], max_tokens: int = 700, json_mode: bool = False) -> dict:
        """json_mode asks for a JSON object; models that reject response_format are retried without it."""
        if not self.cfg.configured:
            raise AzureAIError("ai_not_configured")
        url, params, needs_model = self._url("chat", self.cfg.chat_deployment, self.cfg.endpoint)
        body: dict = {"messages": messages, self.cfg.max_tokens_param: max_tokens}
        if needs_model:
            body["model"] = self.cfg.chat_deployment
        if self.cfg.temperature is not None:
            body["temperature"] = self.cfg.temperature
        if json_mode:
            try:
                data = self._post(url, params, {**body, "response_format": {"type": "json_object"}}, self.cfg.api_key)
            except AzureAIError as exc:
                if exc.code != "ai_bad_request":
                    raise
                data = self._post(url, params, body, self.cfg.api_key)
        else:
            data = self._post(url, params, body, self.cfg.api_key)
        try:
            choice = data["choices"][0]
            text = choice["message"].get("content") or ""
        except (KeyError, IndexError, TypeError) as exc:
            raise AzureAIError("ai_bad_response") from exc
        if choice.get("finish_reason") == "content_filter":
            raise AzureAIError("ai_content_filtered")
        return {"text": text.strip(), "usage": data.get("usage") or {}, "model": data.get("model") or self.cfg.chat_deployment}

    def embed(self, texts: list[str], batch_size: int = 16) -> list[list[float]]:
        if not self.cfg.configured:
            raise AzureAIError("ai_not_configured")
        endpoint = self.cfg.embed_endpoint or self.cfg.endpoint
        api_key = self.cfg.embed_api_key or self.cfg.api_key
        url, params, needs_model = self._url("embed", self.cfg.embed_deployment, endpoint)
        out: list[list[float]] = []
        for i in range(0, len(texts), batch_size):
            body: dict = {"input": texts[i:i + batch_size]}
            if needs_model:
                body["model"] = self.cfg.embed_deployment
            if self.cfg.embed_dimensions:
                body["dimensions"] = self.cfg.embed_dimensions
            data = self._post(url, params, body, api_key)
            try:
                items = sorted(data["data"], key=lambda d: d["index"])
                out.extend(item["embedding"] for item in items)
            except (KeyError, TypeError) as exc:
                raise AzureAIError("ai_bad_response") from exc
        return out
