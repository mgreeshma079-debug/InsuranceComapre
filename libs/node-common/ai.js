// Minimal Azure AI Foundry chat-completions client for Node services.
// Mirrors the URL logic of libs/py-common/insure_common/azure_ai.py. Configuration comes only from env vars:
//   AZURE_AI_ENDPOINT, AZURE_AI_API_KEY, AZURE_AI_CHAT_DEPLOYMENT,
//   AZURE_AI_API_STYLE (deployments | v1 | models), AZURE_AI_API_VERSION,
//   AZURE_AI_MAX_TOKENS_PARAM (max_completion_tokens | max_tokens), AZURE_AI_TEMPERATURE (omitted unless set)
// Prompts and response bodies are never logged: they can contain user text.
import { HttpError, log } from './core.js';

const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TIMEOUT_MS = 40_000;

const env = (name) => String(process.env[name] ?? '').trim();

export function azureChatConfig() {
  const style = (env('AZURE_AI_API_STYLE') || 'deployments').toLowerCase();
  const temp = env('AZURE_AI_TEMPERATURE');
  return {
    endpoint: env('AZURE_AI_ENDPOINT'),
    apiKey: env('AZURE_AI_API_KEY'),
    deployment: env('AZURE_AI_CHAT_DEPLOYMENT'),
    style,
    apiVersion: env('AZURE_AI_API_VERSION') || (style === 'models' ? '2024-05-01-preview' : '2024-10-21'),
    maxTokensParam: env('AZURE_AI_MAX_TOKENS_PARAM') || (style === 'models' ? 'max_tokens' : 'max_completion_tokens'),
    temperature: temp && Number.isFinite(Number(temp)) ? Number(temp) : null,
  };
}

export function aiConfigured() {
  const c = azureChatConfig();
  return Boolean(c.endpoint && c.apiKey && c.deployment && ['deployments', 'v1', 'models'].includes(c.style));
}

/** Keep scheme + host only, so a pasted 'Target URI' or project URL still works. */
function baseUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new HttpError(503, 'ai_not_configured');
  }
  if (!/^https?:$/.test(u.protocol) || !u.host) throw new HttpError(503, 'ai_not_configured');
  return `${u.protocol}//${u.host}`;
}

/** Returns { url, needsModel } for the configured API style. */
export function azureChatUrl(cfg = azureChatConfig()) {
  const base = baseUrl(cfg.endpoint);
  const version = encodeURIComponent(cfg.apiVersion);
  if (cfg.style === 'deployments') {
    return { url: `${base}/openai/deployments/${encodeURIComponent(cfg.deployment)}/chat/completions?api-version=${version}`, needsModel: false };
  }
  if (cfg.style === 'v1') return { url: `${base}/openai/v1/chat/completions`, needsModel: true };
  if (cfg.style === 'models') return { url: `${base}/models/chat/completions?api-version=${version}`, needsModel: true };
  throw new HttpError(503, 'ai_not_configured');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(url, body, apiKey, { fetchImpl, retryDelayMs }) {
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'api-key': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      if (attempt === 0) {
        await sleep(retryDelayMs);
        continue;
      }
      throw new HttpError(503, 'ai_unavailable');
    }
    if (RETRY_STATUSES.has(res.status) && attempt === 0) {
      const ra = Number(res.headers?.get?.('retry-after'));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 10_000) : retryDelayMs);
      continue;
    }
    if (res.status === 400) {
      // The body may echo the prompt: inspect it for the content-filter marker only, never log it.
      const text = await res.text().catch(() => '');
      if (text.includes('content_filter')) throw new HttpError(422, 'content_filtered');
      const err = new HttpError(503, 'ai_unavailable');
      err.badRequest = true;
      throw err;
    }
    if (!res.ok) {
      log('azure-ai', 'warn', 'chat request failed', { status: res.status });
      throw new HttpError(503, 'ai_unavailable');
    }
    try {
      return await res.json();
    } catch {
      throw new HttpError(503, 'ai_unavailable');
    }
  }
  throw new HttpError(503, 'ai_unavailable');
}

/**
 * Chat completion. `json: true` asks for a JSON object and retries once without response_format when the
 * model rejects it (a 400 that is not a content filter). Returns { text, usage }.
 * Errors: 503 ai_not_configured | 422 content_filtered | 503 ai_unavailable.
 */
export async function azureChat(messages, { json = false, maxTokens = 600, fetchImpl = globalThis.fetch, retryDelayMs = 1000 } = {}) {
  if (!aiConfigured()) throw new HttpError(503, 'ai_not_configured');
  const cfg = azureChatConfig();
  const { url, needsModel } = azureChatUrl(cfg);
  const body = { messages, [cfg.maxTokensParam]: maxTokens };
  if (needsModel) body.model = cfg.deployment;
  if (cfg.temperature !== null) body.temperature = cfg.temperature;
  const opts = { fetchImpl, retryDelayMs };
  let data;
  if (json) {
    try {
      data = await post(url, { ...body, response_format: { type: 'json_object' } }, cfg.apiKey, opts);
    } catch (err) {
      if (!err?.badRequest) throw err;
      data = await post(url, body, cfg.apiKey, opts);
    }
  } else {
    data = await post(url, body, cfg.apiKey, opts);
  }
  const choice = data?.choices?.[0];
  if (!choice || typeof choice !== 'object') throw new HttpError(503, 'ai_unavailable');
  if (choice.finish_reason === 'content_filter') throw new HttpError(422, 'content_filtered');
  const text = typeof choice.message?.content === 'string' ? choice.message.content.trim() : '';
  return { text, usage: data.usage && typeof data.usage === 'object' ? data.usage : {} };
}
