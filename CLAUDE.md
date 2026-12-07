# InsureCompare: agent context

InsureCompare is an insurance aggregator in the style of Policy Bazaar. Users compare
quotes for health, life, motor and travel cover, buy a policy, pay for it, and file
claims. The app is a polyglot microservice system that runs **natively on localhost**.

## Golden rules (read before touching code)
1. **Never read, print or edit `.env`, `*.pem`, or `services/auth-service/keys/`.** Secrets come from env vars. `.env.example` documents them.
2. **Never hardcode secrets, tokens or passwords** in source, tests or docs. Tests set dummy values via env.
3. **Every service endpoint other than `/health` requires the internal token.** Python services use `insure_common.internal_auth`. Node services use `requireInternal` from `@insure/common`. Only the gateway is exposed to browsers.
4. **AuthZ lives in the owning service.** The gateway authenticates (JWT) and the service authorizes (owner check / role). Never trust `x-user-*` headers unless the internal token is valid.
5. **Money and prices are server-authoritative.** Never accept a premium or amount from the client. Re-derive it from the stored quote or policy.
6. **Card data (PAN/CVV) touches only payment-service**, is never stored or logged, and only `last4` and the brand are persisted.
7. After changing a service, run its tests (`npm run test:svc -- <service-name>`).

## Architecture
`services.json` is the single source of truth for names, languages, ports and dirs.

| Service | Lang | Port | Owns |
|---|---|---|---|
| api-gateway | Node/Express | 8080 | routing, JWT (RS256 via JWKS) verification, rate limits, CORS, header sanitising |
| auth-service | FastAPI | 8001 | users and credentials, scrypt hashes, access tokens and refresh rotation, JWKS, lockout |
| quote-service | FastAPI | 8002 | premium rating engine; stores quotes with a 30-minute expiry |
| policy-service | FastAPI | 8003 | policy issuance and lifecycle (PENDING_PAYMENT → ACTIVE) |
| claims-service | FastAPI | 8004 | claims workflow and fraud scoring |
| user-service | Node | 8101 | profile, KYC (PAN masked) |
| catalog-service | Node | 8102 | insurers, plans, categories |
| payment-service | Node | 8103 | mock card charges, idempotency, activating policies |
| notification-service | Node | 8104 | in-app/email(mock) notifications |
| rag-service | FastAPI | 8005 | RAG assistant on Azure AI Foundry: policy documents, hybrid retrieval, grounded answers |
| frontend | React+Vite | 5173 | SPA; proxies `/api` to the gateway |

Request flow: Browser → gateway `/api/<svc>/...` → gateway strips spoofed `x-user-*`, verifies the Bearer JWT, injects `x-user-id/email/role` and `x-internal-token` → service.
Service-to-service calls use `callService()` / `call_service()`, which add the internal token. Calls carry either the end user's identity (for owner checks) or `{role:"service"}`.

Roles: `customer`, `agent` (reviews claims), `admin`, `service` (internal only).

## Layout
```
services/<name>/            one dir per microservice
  python: app/main.py, app/*.py, tests/, requirements.txt, pytest.ini
  node:   src/app.js (createApp), src/server.js (listen), test/*.test.js, package.json
libs/node-common            @insure/common: express bootstrap, internal auth, sqlite, zod validate, callService
libs/py-common              insure_common: create_app, internal_auth, require_roles, db, call_service
frontend/                   React SPA
scripts/                    dev runner, setup, tests, health check, end-to-end test
docs/ARCHITECTURE.md        system design, data ownership, authN/authZ, flows, state machines (read first)
.claude/                    agent harness: settings.json, hooks/, agents/, skills/
```

## Agent harness (`.claude/`)
You work inside a harness. It enforces the rules above, so don't try to work around it. If it blocks something you genuinely need, tell the user.
- **Authorization:**
  - `settings.json` permissions: tests, health, e2e and builds are allowed; installs, commits, pushes and docker ask first; secrets, `--force` and publishing are denied.
  - `hooks/guard-shell.mjs` blocks secret reads, env dumps, `curl | sh`, destructive git and skipping verification.
  - `hooks/guard-files.mjs` blocks reading or writing `.env`, keys and credentials; editing the harness itself, the lockfile or service DBs; and writing hardcoded secrets.
- **Verification:**
  - `hooks/post-edit-verify.mjs` syntax-checks every edited file (py_compile, `node --check`, JSON) and records which service you touched.
  - `hooks/stop-gate.mjs` runs that service's tests (or the frontend build) when you try to finish, and blocks if they fail.
- **Context:** `hooks/session-start.mjs` injects the live up/down status of every service.
- **Subagents:** `security-reviewer` (read-only review of routes against ARCHITECTURE.md §4) and `microservice-builder` (builds inside one service following conventions).
- **Skills:** `verify-stack` (tests → build → health → e2e) and `add-endpoint` (checklist for a new API).
Each service owns its own SQLite file in `services/<name>/data/` (database-per-service). Never read another service's DB. Call its API instead.

## Commands
```
npm run setup            # first time: .env with random secrets, Python venv, pip install, npm install
npm run dev              # start ALL services + frontend (one terminal, prefixed logs)
npm run dev -- auth-service quote-service   # start a subset
npm test                 # all unit tests (node:test + pytest)
npm run test:svc -- <service>              # one service
npm run health           # hit /health on every service
npm run e2e              # full customer journey through the gateway (needs npm run dev)
npm run docker:build     # build all images (docker compose; see docs/DOCKER.md)
npm run docker:push      # push to Docker Hub as $DOCKERHUB_USER/insurecompare-<svc>:$IMAGE_TAG
npm run docker:up        # run the whole app in containers -> http://localhost:5173
```
Containers: each service has a `Dockerfile` (build context = repo root). Node services listen on `HOST` (default
127.0.0.1; containers set 0.0.0.0). Compose overrides the `*_URL` vars with container names.
Python lives in `.venv` at the repo root. Python services run with `PYTHONPATH=libs/py-common`.

## Conventions
- Python: FastAPI routers in `app/main.py`; pydantic v2 models with `extra="forbid"`; sync endpoints; `sqlite3` via `insure_common.db.connect()`.
- Node: ESM, Express 5 (async errors propagate), validate every body with `validate(zodSchema, req.body)`.
- Errors: JSON `{ "error": "<snake_code>", "details"?: ... }`. Never leak stack traces.
- Logs: structured JSON. Never log tokens, passwords, PAN, CVV or full PAN/Aadhaar.
- Tests: node `node --test` with `DB_PATH=:memory:`. Python pytest uses FastAPI `TestClient` with a tmp DB and mocks other services via monkeypatch.
