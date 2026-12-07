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
| claims-service | FastAPI | 8004 | claims, fraud score, decisions, claim drafts, claim documents (PDFs) + AI analyses | fraud scoring and AI document checks; data-science/ML friendly (see §9) |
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
| buy policy, pay, file claim | customer, own resources only, **KYC must be VERIFIED** (403 `kyc_required`) |
| KYC: enter PAN, upload ID proof PDF | customer, own profile |
| KYC review queue, view ID proof, verify/reject | agent or admin; not their own KYC |
| claim drafts: create, upload documents, AI assess, submit | customer, own drafts only (404 otherwise) |
| add more bills (supplementary claim), appeal a decision | customer, own claims only |
| decide an appeal | admin; not their own claim and not the person who made the original decision |
| guardrail event logs (`/guardrails` on rag, claims, user services) | admin |
| download a claim document (PDF) | the claim's owner, agent or admin |
| `POST /retrieve` on rag-service (policy clauses) | `service` role only (claims-service) |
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
The AI-guided way to file the same claim (documents + AI pre-check) is described in §9; KYC, supplementary claims,
appeals and guardrails in §10.

### State machines
- Policy: `PENDING_PAYMENT → ACTIVE → (CANCELLED within the 15-day free-look | EXPIRED)`
- Payment: `PROCESSING → CAPTURED | FAILED`, and `CAPTURED → REFUND_PENDING` if activation fails
- Claim: `SUBMITTED | FLAGGED → APPROVED | REJECTED`, then `APPROVED → SETTLED`. An upheld appeal moves
  `REJECTED → APPROVED` or raises the amount of a partly `APPROVED` claim; settling is blocked while an appeal is open.
- Appeal: `OPEN → UPHELD | DISMISSED` (one per claim).
- KYC: `PENDING → DOCUMENT_REQUIRED (PAN entered) → VERIFIED | IN_REVIEW → VERIFIED | DOCUMENT_REQUIRED`.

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
`GET /status`, and admin `GET/POST /documents`, `POST /documents/seed`, `DELETE /documents/{id}`, plus the internal
`POST /retrieve` (service role only) used by claims-service.

When a customer says they want to file a claim ("I want to file a claim"), `/ask` returns `action: "start_claim"` without
calling the model, and the SPA opens the guided claim flow (§9). Questions *about* claims get a normal answer plus
`action: "offer_claim"`.

## 9. AI claim assistant (claims-service, human in the loop)
The AI validates; a human decides. The assistant collects the documents a claim needs, checks each one, and gives a
**recommendation**. An agent still approves or rejects every claim, and an admin settles it.

```
Chat (AskPanel) "I want to file a claim" ─► ClaimAssistant
  POST /api/claims/drafts {policy_id, claim_type, incident_date, claim_amount, description}
     └─ same rules as POST /claims (ownership via policy-service, ACTIVE, coverage dates, ≤ sum insured)
     └─ returns the required-document checklist for (policy category, claim type)   [server config, not AI]
  for each document:  POST /api/claims/drafts/:id/documents {doc_key, filename, content_base64}
     └─ PDF only, ≤ 5 MB, ≤ 30 pages, text extracted with pypdf (scanned image PDFs are rejected)
     └─ PII masked ─► Azure chat model (JSON) ─► ACCEPTED | NEEDS_REVIEW | REJECTED + summary + issues
  POST /api/claims/drafts/:id/assess
     └─ server checks (missing/rejected docs, claimed > billed, same file twice)
     └─ policy clauses ◄─ rag-service POST /retrieve (as service)
     └─ Azure chat model ─► LIKELY_ELIGIBLE | NEEDS_MORE_INFO | NOT_ELIGIBLE + reasons citing clauses
  POST /api/claims/drafts/:id/submit ─► normal claim SUBMITTED / FLAGGED (fraud score as before)
Agent (Staff page) sees the AI recommendation, document checks and the original PDFs ─► decides (final)
```

| Decision | Why |
|---|---|
| The AI recommends, the agent decides | No money moves on a model output. A note is required in the UI when the agent overrides the AI, and the log records `agreedWithAi` |
| Required documents are server configuration (`checklist.py`) | The list must not change with the model's mood. The AI only judges what was uploaded |
| A missing or rejected required document always means `NEEDS_MORE_INFO` | Server rules override the model |
| `NOT_ELIGIBLE` needs a citation of a retrieved clause, or it is downgraded | Grounding. An exclusion claim must point at the policy wording |
| Customer text (description, PDF text, AI summaries of it) sits in `<<<UNTRUSTED-<nonce>` blocks with a random per-request nonce and `<<<`/`>>>` runs stripped; output is strict JSON, validated and clamped | Prompt injection inside an uploaded PDF cannot close the block or change the output format |
| Instruction-like text in a PDF or the description forces the document to `NEEDS_REVIEW` and blocks `LIKELY_ELIGIBLE` | Attempts to steer the AI go to a human instead of being trusted |
| Upload, assess and submit claim the draft with conditional `UPDATE`s (`status='OPEN'`, `docs_version`) | No double claims from one draft; an assessment is never attached to documents it did not see |
| Customers see the verdict, reasons and missing items only; `agent_notes`, `server_findings` and the model name are staff-only | The pre-check cannot be used as an oracle to tune a forged document |
| PAN/Aadhaar/card/phone/email masked before the model | Names, dates and amounts are kept because the checks need them |
| Invented currency amounts are stripped from AI text; the claim amount is the customer's, checked against sum insured | Money stays server-authoritative. The AI never sets an approved amount |
| Original PDFs stored in claims-service's own DB; download only for the owner and staff, `no-store` | Agents verify the source, not just the AI summary |
| Limits: 10 open drafts per customer; drafts inactive for 7 days are refused (410) and purged with their PDFs (on startup and on each new draft); 25 uploads and 10 assessments per draft, counted before parsing; gateway 20 POSTs/min under `/api/claims/drafts`; Azure calls 40 s × 2 attempts | Bounded AI cost, worker time and retention of sensitive documents |

## 10. KYC, more money later, and guardrails

### KYC (user-service, AI-checked, human fallback)
```
Profile (name, DOB) ─► POST /users/me/kyc {pan} ─► DOCUMENT_REQUIRED
POST /users/me/kyc/document {doc_type: pan_card | aadhaar, PDF}
   ├─ code: PDF checks (≤5 MB, ≤5 pages, has text), PAN on document == PAN entered, DOB on document == profile DOB,
   │        instruction-like text
   ├─ AI (masked text, untrusted block): is it that kind of ID? does the name match the profile?
   └─ VERIFIED only if every check passes; wrong document ─► DOCUMENT_REQUIRED; anything unclear ─► IN_REVIEW
Agent/admin: GET /users/kyc/reviews, view the PDF, POST /users/kyc/:userId/decision (not their own)
policy-service (buy) and claims-service (file) ask user-service, as the user, and refuse unless VERIFIED.
```
The PAN is compared in code and never sent to Azure. Profiles verified before this feature stay verified.

### More money later (claims-service)
| Situation | Endpoint | Rules |
|---|---|---|
| More bills from the same incident (follow-up visit, medicines, more repairs) | `POST /claims/:id/supplementary {claim_amount, description}` → a linked draft, then the normal document / AI pre-check / submit flow | Original filed with documents, not rejected, not itself supplementary, and **not under appeal** (re-checked at submit); at most 3 per claim; checklist = additional bills + receipts; the AI judges only the new bills; the new claim is `kind=SUPPLEMENTARY` with `parent_claim_id`; an agent cannot approve it if the original was rejected |
| Disagree with a rejection or partial approval | `POST /claims/:id/appeal {reason, documents ≤2}` | One per claim, within 30 days of the decision, not after settlement, and **not while the claim has additional bills** (an appeal and a supplementary could pay one expense twice); new PDFs are AI-checked; the AI writes a review (`UPHOLD / PARTIAL / DISMISS / UNCLEAR`) for staff only |
| Appeal decision | `POST /claims/:id/appeal/decision {UPHELD + approved_amount | DISMISSED, note}` | Admin only; not the original decider; upheld amount > previous and ≤ claimed; settling blocked while open |

### Guardrails
| Guardrail | Where | Effect |
|---|---|---|
| Topic guard | rag-service, before any AI call, plus an `OFF_TOPIC` rule in the prompt | Coding, politics, medical/legal/investment advice, jokes... get a polite refusal; anything mentioning insurance passes |
| Prompt-injection | rag-service question; claim description, claim PDFs, appeal text, KYC PDFs | Question refused; documents forced to human review |
| Output safety guard (`insure_common.guardrails.guard_output`) | every AI text shown to customers or staff (answers, document summaries, pre-checks, appeal reviews) | Removes sentences promising payment/approval or giving medical/legal advice; masks personal numbers |
| Grounding + money guards | rag answers and claim pre-checks | Must cite real sources; invented rupee amounts removed; `NOT_ELIGIBLE` needs a real clause |
| KYC gate | policy-service, claims-service | No purchase or claim without verified KYC |
| Remaining cover | claims-service: filing, draft submit, supplementary, agent approval, appeal upheld | All claims on a policy (pending claimed + approved) ≤ sum insured. Checked inside the same `BEGIN IMMEDIATE` transaction as the write, so parallel requests cannot both pass |
| Duplicate bill | claims-service uploads, appeal documents, and again at submit | Matched on the file hash **or** a hash of the normalised text (a re-saved copy still matches). At upload: rejected without an AI call if used in a submitted claim, another customer's draft or an appeal. At submit (locked): refused if used in any submitted claim, including the customer's own |
| Atomic state changes | decide, settle, appeal, appeal decision, submit | Conditional `UPDATE ... WHERE status = ...` with row-count checks: one decision, one settlement, one payout |
| Claimed vs billed | claims pre-check | Claimed more than the AI-extracted bill total ⇒ finding for the agent; never `LIKELY_ELIGIBLE` with risky signals |
| Human decision | claims, appeals, KYC review | AI only recommends; overrides are logged (`agent_overrode_ai`, `appeal_decided`) |

Every hit is stored in the owning service's `guardrail_events` table (rule, severity `info|warn|block`, user id, reference,
short code — never user text) and exposed to admins at `GET /api/rag/guardrails`, `/api/claims/guardrails`,
`/api/users/guardrails`. The Staff page merges them into a dashboard.
