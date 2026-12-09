# ProcureFlow Expense Reconciliation & Refunds

## Purpose
This module accounts for real spending against a previously approved purchase request, without rewriting that original approval. It distinguishes an **unused budget** from **money actually advanced to an employee** and records proof of any returned funds.

## Roles
- Facility Manager, ICT, Logistics Manager, Procurement Manager: start a report **only against a request originally made by that user**, edit/save drafts, upload purchase receipts, submit, and provide refund transfer evidence when required.
- Procurement Manager: independently review reports submitted by Facility, ICT, and Logistics users whose request is assigned to them. If the assigned manager is absent/inactive, route to the sole active Procurement Manager if there is exactly one; otherwise notify Admin to resolve assignment, without granting broad access. Can approve expenses, return for correction, or reject with a mandatory reason.
- Approver / MD: independently review Procurement Manager-originated reconciliations, including rejection/correction; no Procurement self-approval.
- Finance: classifies post-approval funding as *Budget Only* or *Employee Advance*, records actual **Finance-confirmed** amount released and disbursement reference, verifies incoming refunds and rejects unverifiable transfer proof.
- Admin / Auditor: read-only historical oversight through the register.

## Status sequence
1. Draft → Submitted → (Returned for Correction → Submitted), Rejected, or Funding Verification Pending.
2. Funding Verification Pending → Savings Recorded (no employee advance) / Completed (advance fully accounted for) / Refund Pending.
3. Refund Pending → Refund Submitted → Completed, Partially Refunded, or Refund Pending, depending on verified transfers.

A rejected refund submission does **not** count as money received. Partially verified refunds retain the outstanding difference. An employee cannot submit more than the remaining balance, including already-submitted transfers.

## Financial rules
- Original approved request and its item prices are immutable historical snapshots in the reconciliation.
- Actual cost = SUM(actual quantity × actual unit price) rounded to naira/kobo precision.
- Budget difference = original approved amount − actual expense total.
- Verified refund due = Finance-confirmed employee advance − actual expenditure − bank-verified refunds.
- Savings require no cash refund **unless an employee advance is confirmed by Finance**. Vendor payments are not employee advances.
- Over-budget reports are submitted with mandatory explanations and receipts; Procurement verifies and forwards them to the Approver for independent exception authorization. Procurement-originated reports go directly to the Approver. Finance cannot verify over-budget reports without recorded exception approval.
- Each line must explicitly confirm actuals (including genuine zero); changed quantity/price requires a line-specific reason. Total variance or zero spend requires an overall explanation.
- An originator may withdraw their own Submitted reconciliation before an independent decision or exception forwarding, with a mandatory reason. The same record returns to Draft, review reminders are retired, the assigned reviewer is notified, and the signed audit history is preserved. Previously submitted drafts cannot be deleted. Resubmission clears current-cycle reviewer fields while retaining history. Review and withdrawal requests must match the current submission timestamp; review requests must also match the current review stage to reject stale browser decisions.
- Submit saves current entries and validates in one transaction. Never-submitted drafts can be archived, preserving evidence and audit history; the request becomes eligible for a new draft.
- Reported expenses require at least one purchase receipt file before submission.
- Refunds require a bank transfer date, reference, amount, and separate proof; Finance must explicitly verify arrival in the company account.
- Supporting files are PDF/JPEG/PNG/WebP up to 2.5 MB. Stored as BYTEA with SHA-256 fingerprint. Access is authenticated and role/record-scoped.
- One reconciliation per purchase request to prevent duplicated reporting. Corrections reuse the same record and preserve the workflow event history.

## Data and controls
Migration: `migrations/postgresql/011_expense_reconciliation.sql`.

Adds only:
- `expense_reconciliations`
- `expense_reconciliation_items`
- `expense_reconciliation_refunds`
- `expense_reconciliation_evidence`
- `expense_reconciliation_events`

Each server-side write verifies the audit signing key, ownership/role, status transition, and amount constraints. Actions append to the reconciliation event log, ProcureFlow workflow history, activity log, and signed audit stream. Notifications take the user to the dedicated **Expense Reconciliation** navigation item.

## Operating checklist
1. Employee selects their own approved request and creates a draft.
2. Employee enters actual quantities/prices and saves.
3. Employee attaches genuine purchase receipt(s), then submits.
4. Procurement (or Approver for a Procurement-originated report) verifies independently.
5. Finance checks evidence of actual funds disbursed and classifies the funding.
6. If employee money was advanced, employee returns the unused balance to the verified company bank account and uploads transfer evidence.
7. Finance checks bank transactions before confirming each refund.
8. Admin/Auditor can trace original budget, actual expenditure, approved reconciliation, disbursement classification, verified cash returns, outstanding funds and approvals.

## Limitations
This module does not automatically import a bank feed or prove money was received based solely on employee-uploaded evidence. Finance must compare transactions with bank records. It also does not rewrite the existing purchase request's approval status, previously recorded vendor payments, or cash-advance ledger entries. Those records remain separate audit evidence.

## Release gate
Apply migration `012_expense_reconciliation_controls.sql` to the verified production database before promoting the new application. Do not deploy against an unverified database. Legacy zero lines are not assumed confirmed; return incomplete previously submitted reports for correction. The exception process records authorization only; no automatic transfer or reimbursement is initiated.

## Refund tracking and independent bank credit verification
Migration `013_expense_refund_bank_confirmation.sql` records bank credit reference/date and unique active employee/verified bank references. The server serializes reference checks across all reports and refuses reused references. Finance must enter exact matching bank credit amount, date, reference and a meaningful verification note, with refund proof present. Pending proof does not reduce the outstanding balance; additional partial repayments may be reported up to the unreported balance. The role-scoped Refund Tracking Register shows expected, bank-confirmed, pending and outstanding amounts, with employee, evidence and verifier details. Procurement receives in-app progress notifications; no automatic bank transfer or automatic bank feed is introduced. Finance must inspect the company bank account independently. The review action displays in-app confirmation, processing feedback and inline errors; successful verification retains the report in Register / History.

## Original payment ledger funding
Migration 014 adds explicit funding classification and employee identity at original payment recording, and links the reconciliation to its original payment ID. Procurement verification automatically resolves a single verified NGN payment with matching recipient, sufficient amount and a traceable reference. New Finance payments record actual amount and reference at payment time; a previously recorded Individual payee does not prove the recipient was the employee. Explicit direct payments and unambiguous verified legacy vendor transfers do not create employee debts. Missing, ambiguous, multiple, over-budget or shortfall payments retain Finance exception review with evidence. Existing pending cases can use Refresh from Payment Ledger; newly recorded payments attempt to link after payment commits. Finance retains independent verification of returned money. No historical payment classifications are inferred or backfilled.

Direct supplier payments must match reported actual expenditure before automatic closure; discrepancies remain funding exceptions rather than being counted as savings.

## Refund evidence before original funding confirmation
After independent review, employees may upload evidence of an already-made refund against the positive provisional budget difference while funding remains unresolved. The potential balance is not a debt or an instruction to pay. The evidence is visible to Finance and included separately in the scoped refund register; status stays Funding Verification Pending until funding is established. Finance may confirm the original advance and actual bank receipt in a single transaction, reusing a verified ledger record if available. A rejected receipt does not resolve funding. Pending evidence prevents automatic no-advance closure, and a receipt exceeding the confirmed balance requires discrepancy resolution. No schema change is needed.
