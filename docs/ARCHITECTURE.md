# InsureCompare architecture

## 1. Goal
A Policy-Bazaar style insurance aggregator. Customers compare quotes from several insurers for **health, term life, motor and travel**, buy and pay for a policy, manage KYC and file claims. Agents and admins triage, approve and settle those claims.

## 2. System context
```
                    ┌──────────────────────────────────────────┐
  Customer / Agent  │ React SPA (Vite)            :5173         │
  / Admin  ───────► │ pages: Home, Quote+Compare, Checkout,     │
     browser        │ Account, Claims Desk                      │
                    └───────────────┬──────────────────────────┘
                                    │ /api/*  (same-origin proxy)
                    ┌───────────────▼──────────────────────────┐
                    │ api-gateway (Node/Express)  :8080         │
                    │ JWT verify (JWKS) · rate limit · CORS ·   │
                    │ strip spoofed headers · inject identity   │
                    └─┬─────┬─────┬─────┬─────┬─────┬─────┬────┬┘
                      │     │     │     │     │     │     │    │   x-internal-token + x-user-*
        ┌─────────────▼┐ ┌──▼───┐ │  ┌──▼───┐ │  ┌──▼───┐ │ ┌──▼──────────┐
        │ auth  :8001  │ │quote │ │  │policy│ │  │claims│ │ │notification │
        │ FastAPI      │ │:8002 │ │  │:8003 │ │  │:8004 │ │ │ :8104 Node  │
        └──────────────┘ │ Py   │ │  │ Py   │ │  │ Py   │ │ └─────────────┘
                         └──┬───┘ │  └──▲───┘ │  └──┬───┘ │
                            │  ┌──▼───┐ │  ┌──▼───┐  │  ┌▼──────────┐
                            └─►│catalog│ └──┤payment│◄─┘  │ user :8101│
                               │:8102  │    │:8103  │     │ Node      │
                               │ Node  │    │ Node  │     └───────────┘
                               └───────┘    └───────┘
```
Each box owns a private SQLite database (`services/<name>/data/db.sqlite`). This is the database-per-service pattern: no service reads another service's tables.

## 3. Services, owned data and language choice
| Service | Lang | Port | Owns (data) | Why this language |
|---|---|---|---|---|
| api-gateway | Node/Express | 8080 | none (stateless) | I/O-bound proxying; `jose` for JWKS; mature middleware (helmet, rate-limit, CORS) |
| auth-service | FastAPI | 8001 | users, password hashes, refresh tokens, RSA key | security-critical crypto (`cryptography`, PyJWT); strict pydantic validation |
| quote-service | FastAPI | 8002 | quotes (30-minute expiry) | numeric rating engine; ML pricing later |
| policy-service | FastAPI | 8003 | policies, nominee | domain rules (state machine, coverage dates) as typed models |
| claims-service | FastAPI | 8004 | claims, fraud score, decisions | fraud scoring; data-science/ML friendly |
| user-service | Node | 8101 | profile, KYC status, PAN (masked on output) | simple JSON CRUD |
| catalog-service | Node | 8102 | insurers, plans, categories | read-heavy, cache friendly |
| payment-service | Node | 8103 | payments (last4 + brand only) | payment-gateway SDKs are Node-first; idempotency |
| notification-service | Node | 8104 | notifications | event fan-out / async I/O |
| rag-service | FastAPI | 8005 | policy documents, chunks, keyword + vector index, ask audit, feedback | retrieval + LLM orchestration on Azure AI Foundry (see §8) |
| frontend | React 19 + Vite | 5173 | none | SPA; talks only to the gateway |

Shared code lives in `libs/node-common` (`@insure/common`) and `libs/py-common` (`insure_common`). It covers bootstrap, internal auth, RBAC, validation, SQLite and service calls.

## 4. Authentication and authorization
**AuthN at the edge, AuthZ in the owner.**

1. **Login.** auth-service checks the scrypt password hash. It returns an **RS256 access token** (15 minutes; claims `sub`, `email`, `role`, `iss`, `aud`, `jti`) and sets a **refresh token** cookie (`httpOnly`, `SameSite=Strict`, `Path=/api/auth`). The refresh token is stored hashed and is replaced on every use; reusing an old one revokes every token from the same login.
2. **Gateway.**
   - Deletes any client-sent `x-user-*` or `x-internal-token` headers.
   - Verifies the Bearer JWT against auth-service's `/.well-known/jwks.json`, only accepting `RS256` with the expected issuer and audience. It rejects role `service` coming from a JWT.
   - Injects `x-user-id/email/role` and the shared `x-internal-token`, and drops the raw `Authorization` header.
3. **Service.** Every endpoint except `/health` requires a valid internal token, compared in constant time. The service then applies its own rules:
   - **ownership** (`resource.user_id == caller`); a mismatch returns 404, not 403, so IDs are not revealed
   - **roles**: `customer`, `agent`, `admin`, plus internal `service`
4. **Service-to-service calls** pass either the end user's identity (so the callee enforces ownership) or a `service` identity for privileged internal actions.

| Action | Allowed |
|---|---|
| quote, browse catalog | anyone |
| buy policy, pay, file claim | customer, own resources only |
| activate policy | `service` role only (payment-service) |
| create notification | `service` role only |
| approve/reject claim | agent or admin; not their own claim |
| settle claim, add plans, change roles | admin |

Brute-force protection: gateway rate limit (20 per 15 minutes on login and register) plus an account lock after 5 failed attempts.

## 5. Key flows
### Compare and buy
```
SPA ──POST /api/quotes──► gateway ──► quote-service ──GET /plans──► catalog-service
                                        └─ prices every plan, stores quotes (30 min), returns sorted list
SPA ──POST /api/policies {quote_id, nominee}──► policy-service ──GET /quotes/:id──► quote-service
                                        └─ policy PENDING_PAYMENT, premium copied from the stored quote
SPA ──POST /api/payments (Idempotency-Key) {policy_id, card}──► payment-service
        ├─ GET /policies/:id (as user → ownership + amount) ──► policy-service
        ├─ mock acquirer charge (PAN/CVV never stored)
        ├─ POST /policies/:id/activate (as service) ──► policy-service → ACTIVE
        └─ POST /notifications (as service) ──► notification-service
```
The client never sends a price. The amount always comes from the stored quote or policy.

### Claim
```
SPA ──POST /api/claims──► claims-service ──GET /policies/:id (as user)──► policy-service
   └─ checks ACTIVE, incident date within coverage, amount ≤ sum insured
   └─ fraud score ≥ 0.6 → FLAGGED, else SUBMITTED
Agent ──POST /claims/:id/decision──► APPROVED / REJECTED
Admin ──POST /claims/:id/settle──► SETTLED
```

### State machines
- Policy: `PENDING_PAYMENT → ACTIVE → (CANCELLED within the 15-day free-look | EXPIRED)`
- Payment: `PROCESSING → CAPTURED | FAILED`, and `CAPTURED → REFUND_PENDING` if activation fails
- Claim: `SUBMITTED | FLAGGED → APPROVED | REJECTED`, then `APPROVED → SETTLED`

## 6. Cross-cutting decisions
- **Validation:** zod (Node) and pydantic `extra="forbid"` (Python), which blocks mass assignment.
- **Errors:** JSON `{error, details?}`; no stack traces leave a service.
- **Logs:** structured JSON with a request ID that is passed between services. Token, password, card and PAN fields are redacted.
- **Idempotency:** payments are unique per `(user, Idempotency-Key)`, and a partial unique index allows only one live payment per policy.
- **Config:** `.env`, generated by `npm run setup` with random secrets. `services.json` is the single source of truth for services and ports.

## 7. Evolution path
- SQLite → Postgres per service.
- Synchronous notifications → message broker (RabbitMQ/Kafka) with an outbox.
- Shared internal token → mTLS or signed service JWTs.
- Mock acquirer and KYC → real payment-gateway and NSDL/KRA KYC integrations.
- Docker/Kubernetes deployment.

## 8. RAG assistant (rag-service, Azure AI Foundry)
Answers questions about cover from insurer policy wordings, citing the clause used.

```
SPA AskPanel ─► gateway /api/rag/* (auth optional, 15 asks/min, 90 s timeout) ─► rag-service :8005
                                                                                  │
   ingest (admin): text/markdown ─► section chunks ─► Azure embeddings ─► rag.sqlite (FTS5 + vectors)
   ask: guard-in (mask PII, block injection) ─► embed question ─► keyword (BM25) + vector search
        ─► reciprocal-rank fusion top-k ─► [policy-service as the user, if policy_id] ─► Azure chat model
        ─► guard-out (must cite sources, strip invented amounts) ─► answer + citations ─► audit log
```

| Decision | Why |
|---|---|
| Azure AI Foundry only for embeddings + chat; vectors stay in the service's SQLite | No new infrastructure locally; swap `store.py` for Azure AI Search when the corpus grows |
| Hybrid retrieval (FTS5 BM25 + cosine) merged with RRF | Exact terms ("co-payment", "Section 4") and meaning both matter in policy wording |
| Personal data is never embedded; the customer's policy is fetched live from policy-service with the user's identity | Ownership stays enforced by the owning service; no cross-customer leakage through the index |
| `visibility=internal` documents (agent SOPs) are retrieved only for agent/admin | Same RBAC as the rest of the platform |
| Answers without valid `[n]` citations are replaced by a fallback; currency amounts not present in the sources are stripped | Grounding, and money stays server-authoritative |
| Questions are PII-masked before leaving the service and before the audit log | No PAN/Aadhaar/phone/card numbers sent to the model or stored |
| New document version supersedes the old one (kept, inactive) | Traceable "what did the wording say" history |

Configuration lives in env vars only (`AZURE_AI_*`, see `.env.example`). Endpoints: `POST /ask`, `POST /feedback`,
`GET /status`, and admin `GET/POST /documents`, `POST /documents/seed`, `DELETE /documents/{id}`.
