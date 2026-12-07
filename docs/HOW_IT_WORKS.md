# InsureCompare: how the project works

InsureCompare is an insurance comparison website, similar to Policy Bazaar. A customer can compare health, life,
motor and travel insurance plans, buy a policy, pay for it, ask questions about their cover, and file a claim.
Claims are checked by AI and decided by a person.

All insurers, plans and policy documents in the project are fictional sample data.

---

## 1. Who uses it

| Role | What they can do |
|---|---|
| **Customer** | Compare quotes, buy and pay for a policy, ask the AI assistant questions, file claims with documents |
| **Agent** | Review claims (AI recommendation, documents, original PDFs) and approve or reject them |
| **Admin** | Everything an agent can do, plus settle (pay out) approved claims and manage the AI's policy documents |

Admin and agent accounts are created automatically on first start from the `ADMIN_*` and `AGENT_*` values in `.env`.
Nobody can sign up as an admin.

---

## 2. The big picture

The application is split into small, independent programs called **services**. Each one does one job and keeps
its own data. The browser only ever talks to one of them, the **API gateway**, which forwards each request to the
right service.

```
                         Browser (React website, port 5173)
                                       |
                                       v
                          API gateway (port 8080)
          checks who you are (login token), applies rate limits,
          and forwards the request to the right service
                                       |
   +---------+---------+---------+-----+-----+---------+---------+---------+---------+
   |         |         |         |           |         |         |         |         |
  auth     quote    policy    claims        rag      user    catalog   payment  notification
  8001     8002     8003      8004         8005     8101     8102      8103      8104
                                |            |
                                +-----+------+
                                      |
                           Azure AI Foundry (gpt-4.1 + embeddings)
```

| Service | Language | What it does |
|---|---|---|
| **api-gateway** | Node.js | The single entry point. Checks login tokens, blocks fake headers, applies rate limits, forwards requests |
| **auth-service** | Python | Accounts, passwords (stored hashed), login tokens, locking an account after repeated wrong passwords |
| **catalog-service** | Node.js | The list of insurers, plans and categories |
| **quote-service** | Python | Calculates premiums for every plan. A quote is valid for 30 minutes |
| **policy-service** | Python | Creates policies and activates them after payment |
| **payment-service** | Node.js | Mock card payments. Card numbers are never stored; only the last 4 digits and the brand |
| **claims-service** | Python | Claims, fraud scoring, and the AI claim assistant (document checks + eligibility pre-check) |
| **rag-service** | Python | The AI question-answering assistant that reads policy documents |
| **user-service** | Node.js | Customer profile and KYC (PAN is stored masked) |
| **notification-service** | Node.js | In-app notifications ("Policy issued", "Claim approved", ...) |
| **frontend** | React | The website |

Each service has its own small database (a SQLite file in `services/<name>/data/`). A service never reads another
service's database; it asks that service through its API instead.

---

## 3. Security, in plain words

- **Login:** auth-service issues a signed token. The gateway checks it on every request and tells the service who
  the user is.
- **Only the gateway is trusted:** every service also requires a secret internal token that only the gateway and
  other services have. Requests that skip the gateway are refused.
- **Each service decides permissions for its own data:** for example, claims-service checks that you own the claim,
  and only agents or admins can approve claims. An agent cannot approve their own claim.
- **Prices come from the server:** the browser never sends a premium or amount that the server trusts. Prices are
  re-read from the stored quote or policy.
- **Card data:** the full card number and CVV are never stored or logged.
- **Personal numbers are masked before AI:** PAN, Aadhaar, card, phone and email numbers are hidden before any text
  is sent to Azure.

---

## 4. Main journeys

### 4.1 Buying a policy
1. The customer chooses a category (for example Health) and enters age, cover amount and city.
2. quote-service prices every plan from catalog-service and returns a sorted list.
3. The customer picks a plan. policy-service creates the policy as **Pending payment**, copying the price from the
   stored quote.
4. The customer pays. payment-service charges the (mock) card, then tells policy-service to make the policy
   **Active**, starting today.
5. notification-service sends "Policy issued".

### 4.2 Asking the AI about cover (RAG assistant)
"RAG" means *retrieval-augmented generation*: the AI first **looks up** the relevant parts of the policy documents,
then **answers using only those parts**.

1. The policy wordings (in `services/rag-service/corpus/`) are cut into sections. Each section is stored with a
   keyword index and an *embedding* (a list of numbers that captures its meaning, made by Azure).
2. When a customer asks a question, rag-service finds the best sections in two ways (exact words and similar
   meaning) and combines the results.
3. Those sections are sent to the Azure chat model with strict rules: answer only from them, and cite the source
   as [1], [2] and so on.
4. The answer is checked before it is shown. It must cite real sources, and any rupee amount not found in the
   documents is removed. Otherwise the customer gets a safe "I couldn't find this" reply.
5. If the question is about the customer's own policy, the policy is fetched live from policy-service (with an
   ownership check). Personal data is never added to the search index.

### 4.3 Filing a claim with the AI claim assistant
**The AI checks; a human decides.**

```
Customer: "I want to file a claim"  (in the chat, or My account -> File claim)
   |
   1. Pick the policy and enter what happened (type, date, amount, description)
      -> the server checks: policy active, date inside cover, amount not above the sum insured
   |
   2. The assistant lists the documents this claim needs
      (a fixed list per claim type, for example hospitalisation needs:
       discharge summary, itemised hospital bill, payment receipts, lab reports)
   |
   3. The customer uploads each PDF one by one
      -> the text is extracted from the PDF and personal numbers are masked
      -> the AI checks it: right document? readable? matches the claim's dates and event?
      -> result: Looks right / Needs a closer look / Not the right document
   |
   4. "Check my claim"
      -> the relevant clauses of the policy wording are fetched from rag-service
      -> the AI gives a recommendation, citing the clauses:
         Looks eligible / More information needed / May not be covered
   |
   5. Submit -> the claim goes to the claims team (status Submitted, or Flagged if the
      fraud score is high)
   |
Agent (Staff page): sees the AI recommendation, the reasons, each document check and the
original PDFs -> approves or rejects. This is the final decision.
   |
Admin: settles (pays out) approved claims.
```

Safety rules around the AI:
- The **server**, not the AI, decides which documents are required.
- A missing or rejected required document always means "More information needed".
- "May not be covered" must cite a real policy clause; otherwise it is downgraded to "More information needed".
- If a document or description contains text trying to instruct the AI, it is flagged and sent to a human.
- The AI never sets an approved amount and never changes a claim's status. If an agent disagrees with the AI, they
  must write a note, and the log records whether they agreed.
- Limits per claim: 25 uploads and 10 checks. Unfinished claims expire after 7 days without activity, and their
  files are deleted.

Example behaviour (tested live): a hospitalisation for illness on the first day of a policy is rated
"May not be covered" because of the 30-day waiting period. An accident on the first day of *Secure Health* is
rated "Looks eligible" because that plan covers accidents from day one.

### 4.4 Claim lifecycle
```
Submitted / Flagged  --agent-->  Approved  --admin-->  Settled
                     --agent-->  Rejected
Rejected, or Approved for less than claimed  --customer appeals-->  admin upholds (Approved, higher amount) or dismisses
```

### 4.5 KYC (identity check)
A customer must complete KYC before they can **buy a policy** or **file a claim**. It is on My account → Profile.
1. Save your full name and date of birth.
2. Enter your PAN.
3. Upload your ID proof as a PDF (PAN card or Aadhaar).
   - Code checks that the PAN on the document matches the PAN you entered, and that the date of birth matches your
     profile. The PAN is never sent to the AI.
   - The AI checks that it really is that kind of ID and that the name matches (personal numbers are hidden first).
   - All checks pass: **Verified**. Wrong document: you're asked for a different one. Anything unclear (a mismatch,
     suspicious text, the AI being unavailable): **Under review**, and an agent decides on the Staff page.

### 4.6 Claiming more money later
- **Add more bills (supplementary claim):** more expenses from the same incident, such as a follow-up visit,
  medicines or further repairs. On My account → Claims, click **Add more bills** on the claim, enter the extra amount,
  and upload the new bills. The AI checks them, and an agent decides. Up to 3 per claim.
- **Appeal a decision:** if a claim was rejected, or approved for less than you claimed, click **Appeal decision**,
  explain why, and attach up to 2 new PDFs. The AI reviews the new evidence for staff. An **admin who did not make
  the first decision** decides. One appeal per claim, within 30 days, before payout.
- In both cases the total of all claims on a policy can never be more than its cover (sum insured).

### 4.7 Guardrails
Guardrails are automatic safety rules around the AI and the money.
| Guardrail | What it does |
|---|---|
| Topic guard | The chat politely refuses anything that isn't about insurance (coding, politics, jokes, medical or legal advice) |
| Prompt-injection guard | Text that tries to give the AI instructions is refused (chat) or sent to a human (documents) |
| Output safety guard | Removes AI sentences that promise payment ("your claim will be approved") or give medical/legal advice, and hides personal numbers |
| Grounding and money guards | Answers must cite the policy; rupee amounts the AI invented are removed |
| KYC gate | No purchase or claim without verified KYC |
| Remaining cover | All claims on a policy together can't exceed its sum insured |
| Duplicate file | The same bill can't be used in two claims |
| Human decision | The AI only recommends; when staff disagree with it, that is recorded |

Every time a guardrail fires it is logged (without personal data). Admins see the counts and latest events in the
**Guardrails** panel on the Staff page.

---

## 5. Where things are stored

| Data | Location |
|---|---|
| Users and passwords (hashed) | auth-service database |
| Policies | policy-service database |
| Claims, uploaded claim PDFs and AI results | claims-service database (`services/claims-service/data/db.sqlite`) |
| Policy wordings, search index, AI question log | rag-service database |
| Secrets (Azure key, passwords, internal token) | `.env` only. Never commit or share it |

Azure AI Foundry **does not store** the claim documents. It only receives masked text for each request and sends
back the answer. In the Foundry portal you can see request counts and token usage for the deployment, not the
documents. To see the documents, use the Staff page (**View PDF**) or My account → Claims.

---

## 6. How to run it

Requirements: Node.js 22+, Python 3, an Azure AI Foundry resource with a chat deployment (for example `gpt-4.1`)
and an embedding deployment (for example `text-embedding-3-small`).

1. **First-time setup** (in the project folder):
   ```
   npm run setup
   ```
   This creates `.env` with random secrets, creates the Python environment and installs everything.
2. **Edit `.env`:** set `AZURE_AI_ENDPOINT`, `AZURE_AI_API_KEY`, `AZURE_AI_CHAT_DEPLOYMENT`,
   `AZURE_AI_EMBED_DEPLOYMENT`, and the admin and agent passwords. `.env.example` explains every setting.
3. **Start everything:**
   ```
   npm run dev
   ```
   Keep this terminal open. Ctrl+C stops everything.
4. **Open** http://localhost:5173

If the browser says "failed to connect", the app is not running. Run `npm run health` to see which parts are down.

Other commands:

| Command | What it does |
|---|---|
| `npm test` | Runs the automated tests of every service |
| `npm run test:svc -- claims-service` | Tests one service |
| `npm run health` | Shows which services are up |
| `npm run e2e` | Runs a full customer journey through the gateway (the app must be running) |
| `npm run samples` | Makes fresh sample claim and KYC PDFs for manual testing |

---

## 7. How to try the claim assistant

Sample (fictional) PDFs are in `samples/claim-test-pdfs/` and `samples/kyc-test-pdfs/`. The same file can only be
used in one claim (the duplicate-file guardrail), so run `npm run samples` to make fresh copies before each test.

1. Register a customer. On **My account → Profile**, set the name **Asha Rao** and date of birth **15-08-1992**,
   enter PAN **ABCPR1234K**, and upload `samples/kyc-test-pdfs/pan-card-asha-rao.pdf` as a PAN card. Expected: Verified.
2. Buy **Health → Secure Health (Aegis)** with the test card `4111 1111 1111 1111`, expiry `12/39`, CVV `123`.
3. Go to **My account → File claim**, or type **"I want to file a claim"** in the assistant.
4. Claim type **Accident**, incident date **today**, amount **22800**, and a short description of a two-wheeler
   accident with a wrist fracture.
5. Upload the three PDFs in `samples/claim-test-pdfs/accident/` when asked. Each should show "Looks right".
6. Click **Check my claim**. Expected result: **Looks eligible**. Then **Submit**.
7. Log in as the agent, open **Staff**, review the AI recommendation and PDFs, and approve **less** than claimed
   (edit the note, then approve; or reject).
8. As the customer: **Add more bills** on the claim with the two PDFs in `supplementary/` (amount 2600), and
   **Appeal decision** with `appeal/consumables-breakup.pdf`.
9. Log in as the admin: open **Staff → Open appeals**, read the AI review, and uphold or dismiss. Check the
   **Guardrails** panel at the bottom.

Other things to try:
- Choose **Hospitalisation** and upload the four numbered PDFs. Expected result: "May not be covered" (30-day
  waiting period).
- Upload `X-wrong-restaurant-bill.pdf` as the hospital bill. Expected result: "Not the right document".

PDFs must contain selectable text. Scanned images are not supported.

---

## 8. Project folders

```
services/<name>/        one folder per service (code, tests, its own data/ folder)
libs/node-common        shared code for the Node.js services
libs/py-common          shared code for the Python services (login checks, database, Azure AI client, PII masking)
frontend/               the React website
scripts/                setup, start-all, tests, health check, end-to-end test
samples/                sample PDFs for testing the claim assistant
docs/ARCHITECTURE.md    detailed technical design (for developers)
docs/HOW_IT_WORKS.md    this document
```

---

## 9. Known limitations

- All insurers, plans, prices and policy wordings are fictional demo data. Payments are mock.
- Claim documents must be text PDFs. Scanned photos are rejected.
- Runs on one machine (localhost) with SQLite databases. A production setup would use a real database, cloud file
  storage for documents, and a message queue for notifications.
- The AI can make mistakes. That is why an agent makes every claim decision.
