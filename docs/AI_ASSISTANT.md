# ProcureFlow personal AI Assistant v1

Implemented against `main` commit `3f69af5309d5acf3ffedae5f852323590d6b24ca` on the separate branch `feat/procureflow-ai-assistant-v1`. No production deployment or merge is part of this change.

## Scope and current application assessment

This repository contains both the Python/Streamlit app and a newer `web/` Next.js application. This implementation is in **Streamlit** (`app.py`), as requested; it is not an assistant page in the Next.js workspace.

The inspected authoritative code includes `core/auth.py`, `core/permissions.py`, `core/workflow.py`, `core/db.py`, `core/db_backend.py`, `modules/role_workspaces.py`, and the approval policy, payment, receipt, completion, notification and audit services. No repository AGENTS.md was present at this revision.

- Authentication uses an opaque token whose SHA-256 digest identifies an active database session. The assistant rechecks its expiry and live user record at entry, each tool invocation, before cached responses, and after AI execution. Only the explicitly configured user ID with the current `Admin` role/baseline `admin` permission can use it. Disabled, locked, forced-password-change, expired and revoked accounts are denied.
- Approval authority is configurable. `approval_policy_service.py` defaults to NGN 2,000,000; older README text/tests still mention NGN 100,000. The assistant does not invoke policy initialization, infer approval authority, or change limits. It reports recorded routing separately from canonical status routing.
- The Python schema has no company/tenant membership model. V1 reads **one configured deployment database**. Workspace ID scopes assistant metadata and conversation state; it does not implement multi-company authorization. A recognized company/tenant column in the relevant schema disables this adapter. Separate company databases require separate deployments/configurations until a proper tenant access adapter is added.
- Normal notifications can send email/browser notifications. None of those operations are exposed to the assistant.
- The existing transactional audit-event append helper is reused. Only run metadata, counts and outcomes enter the audit ledger; prompts, response text, source records, keys and provider errors do not.

## Features

An **AI Assistant** entry appears in the existing Admin sidebar after server configuration. The route and services independently enforce access. It supports attention queues, request status/history, spending summaries, management-update drafts and follow-up drafts.

Four typed OpenAI Agents SDK tools are available: `pending_requests`, `request_history`, `spending_summary`, and `missing_receipts`. There are no approval, payment, update, bank-detail, messaging, shell, SQL, browser, hosted-tool, handoff or MCP tools. Every procurement read runs in a database-enforced read-only transaction. Writes are restricted to assistant usage/run metadata and audit events.

The view separates AI-written summaries, interpretations, unsent drafts and the original retrieved facts. Every evidence panel includes references, reporting period and UTC retrieval time. `PR:42` means purchase request database ID 42; `PAY`, `WF` and `AH` mean payment, workflow-event and approval-history IDs. Actual reference labels are available in the local evidence panels.

## Financial and receipt definitions

| Result | Definition |
| --- | --- |
| Paid spending | `payments.status='Paid'`; each payment counted once. Date is payment date, falling back to creation date, matching the Income report. Currency totals remain separate. |
| Gross approved request estimate | The Income report's statuses `Approved`, `Awaiting Payment`, `Approved for Payment`, using approval/update/creation date. Shared definitions live in `core/financial_definitions.py`. |
| Unpaid request estimate | The same approved requests, excluding any with a recorded paid payment, paid flag or paid timestamp. Conflicts remain visible for reconciliation; no assumed remaining balance is calculated. |
| Breakdowns | Paid payments by recorded date, department, vendor ID and current linked request status. Each dimension/currency is grouped in SQL. |
| Missing receipts | Paid payments lacking required document categories from the existing completion service. Superseded and empty-path records do not satisfy the requirement; mismatched request/payment links do not satisfy it. |

The tool accepts inclusive ISO dates (at most 367 days), exact department, vendor ID and current request status. Department attribution follows direct request linkage, then a linked PO's request. Unlinked payments are not included in department/request-status filters. Vendor IDs are visible in retrieved payment details and the existing vendor register/database viewer.

Do not combine payments with expense/receipt/PO totals: they may represent the same transaction. Likewise, outstanding payment queues overlap request commitments. Request estimates do not carry a verified currency and are not final liabilities. Standalone unpaid payments/POs are not added to request estimates. The existing Income report aggregates currencies together; the assistant deliberately separates cash currencies and preserves gross estimates for reconciliation.

Queue/history/reference lists show at most 30 entries. Breakdowns show at most 15 groups per dimension and totals at most 20 currencies; truncation is explicit. Aggregate sums are not calculated from the limited reference list. Physical document availability/content is not checked. Legacy receipt-ID-only links and paid request flags without payment rows need manual reconciliation. Free-form reasons are withheld, so the assistant cannot establish a delay's cause from timestamps or a note-present flag.

## Privacy, limits and persistence

Only a small column allowlist is retrieved. Bank/payee data, credentials, contact details, document paths/bodies, OCR, attachments, private notes and free-form reasons are excluded from outbound evidence. Arbitrary department/vendor/reference/event labels are withheld from the provider but displayed locally. Typed status/date/amount/ID fields remain available. User input and generated prose receive additional credential/contact masking. Do not enter secrets or personal data in questions.

Tracing is disabled per run, sensitive trace data is disabled, Responses `store=False` is set, and raw provider errors are not shown/logged. This does not assert zero retention under the provider's account-level data policies.

Default limits: 20 accepted runs per UTC day, one active run per user/workspace, 6 model turns, 5 tool calls, 1,800 output tokens per model response, 45-second run timeout, 30-second maximum HTTP timeout, no HTTP retries, and 5-second database statement/progress limits. Daily runs can be configured from 1–100 and run timeout from 5–90 seconds. These bound usage; they are not a monetary billing cap. Configure the API project's budget/usage settings separately.

Conversation results stay in the current Streamlit session, isolated by user, workspace and session token digest. Only the latest six exchanges are retained. The provider sees at most two masked preceding user questions, not previous evidence/model replies; new answers retrieve fresh facts. Clear conversation removes this in-memory context. Restart/refresh can clear it. Database reservations prevent resending an already accepted run even after its response cache expires. Failed runs consume quota. Start/finish audits are distinct events; reruns do not duplicate them. Interrupted runs remain recorded and block another run only for the timeout plus a 30-second grace period.

## Configure and try in development/staging

1. Check out the branch in a separate checkout. Point it at an **isolated test/staging database**, not production. Use the existing application setup/migrations and real test accounts; never add test transactions to production.

   ```bash
   git fetch origin
   git switch feat/procureflow-ai-assistant-v1
   python -m venv .venv
   # Activate .venv using your shell's normal command.
   python -m pip install -r requirements.txt
   ```

2. Find your actual Admin account ID in the existing Admin user/database viewer. GitHub identity and the seed Admin ID do not identify your production account; do not assume ID 1.

3. Configure these **server environment variables**. Leave the feature off until owner, workspace, model and secret are set:

   ```dotenv
   PROCUREFLOW_AI_ENABLED=1
   PROCUREFLOW_AI_OWNER_USER_ID=<your-existing-admin-user-id>
   PROCUREFLOW_AI_WORKSPACE_ID=cmotd-staging
   PROCUREFLOW_AI_MODEL=gpt-4.1-mini
   PROCUREFLOW_AI_DAILY_RUNS=20
   PROCUREFLOW_AI_TIMEOUT_SECONDS=45
   ```

   `gpt-4.1-mini` is a documented tools/structured-output model example, not a claim that your API project has access. Use an available Responses model supporting function tools and structured output. No live-model test has been run without your project credentials.

4. Supply `OPENAI_API_KEY` privately through the server's environment/secret manager. Do not paste it into ChatGPT or commit it. Keep the existing database, session-cookie and audit-signing secrets configured. On a local development machine, an ignored `.env.ai.local` can hold test-only configuration; the app does not automatically load it, so launch explicitly:

   ```bash
   python -m dotenv -f .env.ai.local run -- python -m streamlit run app.py
   ```

   Or, if variables are already exported, use `python -m streamlit run app.py`.

5. Sign in as the configured Admin and open **AI Assistant**. Try:
   - “What needs my attention today?”
   - “Investigate request ID 42. What is recorded, and what remains uncertain?”
   - “Summarise paid spending from 2026-10-01 to 2026-10-31 for department Operations, grouped by vendor.”
   - “Prepare a management update for 2026-10-01 to 2026-10-31.”
   - “Draft a follow-up for request ID 42 for my review.”

   Substitute actual **test/staging** IDs and periods. Inspect each evidence panel and compare the gross commitment/paid figures with Income/Payment History. Test a non-owner Admin and a non-Admin account as well.

PostgreSQL migration `012_personal_ai_assistant.sql` adds only `assistant_usage` and `assistant_runs`. The existing migration runner applies it on application startup. SQLite creates the same assistant-owned tables after authorization on first submission. No procurement schema or data is changed by this migration.

For a future authorized Cloud Run rollout, map a Secret Manager version to server variable `OPENAI_API_KEY`, grant that service's runtime identity access to the secret, and supply the nonsecret settings above. This branch includes no deploy command or production workflow. Disable the assistant with `PROCUREFLOW_AI_ENABLED=0`; normal procurement and historical audit records remain available.

## Validation

Verified on 2026-11-04:

- 64 focused SQLite, Streamlit, SDK simulation and existing regression tests passed.
- The disposable PostgreSQL 16 integration passed in [GitHub Actions](https://github.com/Abundance34/cmotd-workspace/actions/runs/41823996156), including all existing migrations, the four tools, database-enforced read-only access, standalone payments and duplicate-safe audit events.
- The local full suite produced 153 passed, 5 failed and 1 skipped. All five failures reproduce on the unchanged baseline; the local PostgreSQL test was skipped because a local server could not start in this workspace. Its CI execution passed separately.
- No live OpenAI model, production database or production deployment was used.

Run the isolated assistant and relevant existing regression tests:

```bash
python -m pytest tests/test_ai_assistant.py tests/test_permissions.py tests/test_configurable_approval_limit.py tests/test_e2e_workflow_enhancements.py tests/test_reports.py -q
```

The tests exercise live authorization/revocation, owner and session/workspace separation, read-only enforcement, actual report reconciliation, currency separation, overlapping records, empty/ambiguous data, receipt category policy, withheld malicious record text, SQL parameterization, bounded lists/tools, concurrent reservations, idempotent audit/run behavior, API failure handling, unavailable credentials, the actual Agents SDK loop with a **simulated model**, and Streamlit form/rerun behavior. They make no OpenAI requests.

A PostgreSQL integration test creates/drops a fresh database on an explicitly supplied **localhost-only test server**. It never uses the application's normal database URL as its target:

```bash
# Set this privately to a disposable local test server with CREATEDB permission:
# PROCUREFLOW_AI_TEST_POSTGRES_URL=postgresql://...@127.0.0.1:5432/postgres
python -m pytest tests/test_ai_assistant_postgres.py -q
```

The branch-only `Personal AI Assistant tests` workflow provisions PostgreSQL 16 and runs this integration plus the isolated regression subset. It performs no deployment.

The full baseline suite at commit `3f69af5` has five pre-existing failures in this execution environment: two legacy NGN 100,000 threshold assertions, a naive-timezone expiry assertion, an uninitialized PDF audit fixture, and the repository-wide PostgreSQL/schema audit. These must not be mistaken for assistant regressions or fixed by changing live financial rules. Live-model behavior and production Cloud SQL/Cloud Run have not been tested by the simulated suite.

## Official API sources checked

- [OpenAI Agents SDK quickstart](https://developers.openai.com/api/docs/guides/agents/quickstart?lang=python)
- [Agent definitions and local context](https://developers.openai.com/api/docs/guides/agents/define-agents)
- [Running agents](https://developers.openai.com/api/docs/guides/agents/running-agents)
- [Tracing and observability](https://developers.openai.com/api/docs/guides/agents/integrations-observability)
- [Python SDK configuration example](https://developers.openai.com/cookbook/examples/agents_sdk/security_scanners_with_agents_sdk)
- [GPT-4.1 mini model](https://developers.openai.com/api/docs/models/gpt-4.1-mini)

Implementation APIs were also checked directly against installed `openai-agents==0.24.0`. The SDK loop is tested without network calls; model access, model wording quality and provider outages still require a credentialed staging smoke test before any production rollout.
