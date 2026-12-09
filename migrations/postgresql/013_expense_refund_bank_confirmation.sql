-- Record independent bank credit evidence and prevent duplicate active refund references.
BEGIN;
ALTER TABLE expense_reconciliation_refunds ADD COLUMN IF NOT EXISTS bank_credit_reference TEXT;
ALTER TABLE expense_reconciliation_refunds ADD COLUMN IF NOT EXISTS bank_credit_date DATE;
CREATE UNIQUE INDEX IF NOT EXISTS ux_expense_refund_active_transfer_ref ON expense_reconciliation_refunds (upper(regexp_replace(transfer_reference,'[[:space:]]','','g'))) WHERE status IN ('Submitted','Verified');
CREATE UNIQUE INDEX IF NOT EXISTS ux_expense_refund_verified_bank_ref ON expense_reconciliation_refunds (upper(regexp_replace(bank_credit_reference,'[[:space:]]','','g'))) WHERE status='Verified' AND bank_credit_reference IS NOT NULL;
COMMIT;
