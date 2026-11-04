# Personal AI Assistant — Next.js, Vercel and Neon

This release targets the current `web/` application at production baseline `3f69af5`, not the legacy Streamlit app. It uses the OpenAI Agents SDK for TypeScript (`@openai/agents` 0.21.0). The earlier Python implementation remains on its separate branch and is not included here.

## What is available

The configured Admin sees **AI Assistant** in Overview navigation. Verified record views work without an OpenAI key: attention queues, request histories, spending filters and missing receipts. AI-written answers, management updates and unsent follow-up drafts require a server-side key. Missing credentials are shown honestly; no generated text is presented as an actual model response.

Both the API and every read tool validate the active session cookie against `user_sessions`, live Admin role, `admin` permission, owner ID, account state, password-change flag and session expiry. Client-supplied identities are never accepted. Results are reauthorized before returning. The current schema has no company membership model; one deployment/database is supported. Workspace ID scopes usage/audits, not company access. Recognized company/tenant columns cause access to fail closed pending a tenant adapter.

## Evidence and financial definitions

- Four tools only: `pending_requests`, `request_history`, `spending_summary`, `missing_receipts`. No SQL, shell, bank, approval, payment, procurement-write or message-send tools.
- Every procurement query runs in a PostgreSQL read-only transaction. Internal SQL uses fixed statements and bound parameters. Existing approval limits, workflow actions and financial records are unchanged.
- Paid spending counts each `payments.status='Paid'` row once by payment date, falling back to creation date, matching Income. Currency totals stay separate. Existing Income aggregates currencies together, so compare individual currencies or reconcile the same currency set.
- Gross approved estimates use the Income report's shared statuses (`Approved`, `Awaiting Payment`, `Approved for Payment`) and approval/update/creation dates. Unpaid estimates exclude paid-linked requests and paid flags/timestamps. Partial-payment balances are not inferred. No expense/receipt/PO totals are added to payments.
- Date, exact department, vendor ID and current linked request-status filters apply where linkage supports them. Unlinked payments remain unallocated. SQL totals cover all matching rows; displayed references are limited to 30, groups to 15 and currencies to 20. Truncation is explicit.
- The existing Finance Pending Receipt KPI counts paid rows with `receipt_id IS NULL`. Missing evidence additionally checks valid receipt-table links and nonempty file metadata, rejecting superseded or contradictory links. It does not impose a new receipt-category or closure rule. Physical files and authenticity are not checked.
- Each evidence panel includes record references, reporting period and UTC retrieval timestamp. Narratives, interpretations and drafts are separate. Status/age/note-present flags do not establish a reason for delay; free-form history reasons are withheld from the provider.

## Privacy and availability

The tools project only allowlisted columns. Bank/payee details, credentials, contact fields, document paths/bodies, OCR and narrative notes/reasons are never sent to the provider. Arbitrary department/vendor/reference/event labels stay in the local evidence panel and are withheld from provider payloads. Questions and generated prose receive additional credential/contact masking. All generated content is rendered as text, with no HTML/Markdown execution or external images.

Tracing and sensitive SDK logs are disabled; Responses storage is disabled. These settings do not promise zero provider retention under account-level policies. Keep secrets out of questions.

Defaults: 20 accepted requests per UTC day (including record views), one active request per owner/workspace, 5 tool calls, 6 model turns, 1,800 output tokens per response, 45-second run cancellation, 30-second model/HTTP timeout, zero model/HTTP retries, 5-second SQL statement and lock limits. These are usage controls, not a monetary billing cap. Configure the OpenAI project's budget separately.

Conversation results exist only in component memory (last six exchanges); no browser persistent storage is used. User/workspace/session scopes are checked on entry, focus, periodic access refresh and each request. No previous tool output or model prose is replayed to the provider; at most two masked previous user questions are sent. Navigation/refresh does not resubmit model calls. Unique run IDs and database reservations prevent duplicate execution/audits across tabs or workers. Failed requests consume quota. Interrupted requests unlock after 90 seconds and are not automatically retried.

Only `assistant_usage`, `assistant_runs` and signed v2 audit events are written. Prompts, answers and procurement evidence are not persisted in these tables or logs. The existing serialized v2 audit service is reused and its signing key must verify before submissions.

## Server setup and deployment

Apply `web/migrations/20261104_ai_assistant.sql` to the intended database. It adds only assistant metadata tables/indexes. Do not run test fixtures on production.

Set the following in Vercel **procure-flow → Settings → Environment Variables** for Production:

```dotenv
PROCUREFLOW_AI_ENABLED=1
PROCUREFLOW_AI_OWNER_USER_ID=<existing Admin database ID>
PROCUREFLOW_AI_WORKSPACE_ID=cmotd-production
PROCUREFLOW_AI_MODEL=gpt-4.1-mini
PROCUREFLOW_AI_DAILY_RUNS=20
```

Add `OPENAI_API_KEY` as a sensitive server variable. Never use a `NEXT_PUBLIC_` prefix, paste it into chat, or commit it. Existing `DATABASE_URL` and `PROCUREFLOW_AUDIT_SIGNING_KEY_V2` remain server-managed. The inspected deployment had no OpenAI key at implementation time. Record views remain usable without it; the UI explicitly disables AI questions.

Environment changes require redeploying the latest assistant release. Use a Responses model with function tools and structured output available to your API project; `gpt-4.1-mini` is the configured example, not a guarantee of account access. After adding the key, try “What needs my attention today?”, a dated management update, and a follow-up for an actual request. Compare evidence with Income/Finance before relying on AI wording.

Build from `web` with `npm ci && npm run build`. The assistant overlay runs after the repository's historical parity overlays, preserving existing workflow/UI patches. No Cloud Run service or Python runtime is required. Disable with `PROCUREFLOW_AI_ENABLED=0` and redeploy; procurement and prior audit history remain available.

## Validation

```bash
cd web
npm ci
npm run test:assistant
npm run typecheck
npx playwright install chromium
npx playwright test
npm run build
```

Local database tests use isolated PGlite (PostgreSQL compiled to WASM). CI repeats the tests on a disposable PostgreSQL 18 service using `ASSISTANT_TEST_DATABASE_URL`, which must name a localhost `assistant_test*` database. These tests reset only that explicitly isolated database. Browser tests render the real component against mocked responses. The SDK test executes the actual agent/tool loop with a simulated model, not a live OpenAI call.

Coverage includes authorization, revoked/expired sessions, user/workspace isolation, tenant fail-closed checks, database read-only enforcement, report reconciliation, currencies/filters, empty/ambiguous records, malicious record-text withholding, receipt-link discrepancies, bounds, concurrent idempotency, audit events, quotas, unavailable credentials, provider failures, UI state and plain-text output. Live-model validation remains pending until a key is configured.

Official APIs were checked against installed SDK types and the [OpenAI Agents SDK quickstart](https://developers.openai.com/api/docs/guides/agents/quickstart) and [running agents](https://developers.openai.com/api/docs/guides/agents/running-agents).
