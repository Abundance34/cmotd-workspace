-- Record payment purpose and originator at the original disbursement; link reconciliation to that immutable source.
BEGIN;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS funding_classification TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS funding_employee_id BIGINT REFERENCES users(id);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS funding_attested_at TIMESTAMPTZ;
ALTER TABLE expense_reconciliations ADD COLUMN IF NOT EXISTS funding_payment_id BIGINT REFERENCES payments(id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_expense_funding_payment ON expense_reconciliations(funding_payment_id) WHERE funding_payment_id IS NOT NULL;
COMMIT;
