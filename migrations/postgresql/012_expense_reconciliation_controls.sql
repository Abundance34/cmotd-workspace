-- Preserve deleted drafts and their evidence/events; allow a replacement draft.
BEGIN;
ALTER TABLE expense_reconciliations ADD COLUMN IF NOT EXISTS exception_approved_by BIGINT REFERENCES users(id);
ALTER TABLE expense_reconciliations ADD COLUMN IF NOT EXISTS exception_approved_at TIMESTAMPTZ;
ALTER TABLE expense_reconciliation_items ADD COLUMN IF NOT EXISTS actual_entered BOOLEAN NOT NULL DEFAULT FALSE;
-- Nonzero historical amounts are evidence of entry. Legacy zero lines must be explicitly confirmed before review.
UPDATE expense_reconciliation_items SET actual_entered=TRUE WHERE actual_entered=FALSE AND (actual_quantity<>0 OR actual_unit_price<>0);
CREATE UNIQUE INDEX IF NOT EXISTS ux_expense_reconciliations_active_request ON expense_reconciliations(request_id) WHERE status<>'Deleted Draft';
ALTER TABLE expense_reconciliations DROP CONSTRAINT IF EXISTS expense_reconciliations_request_id_key;
COMMIT;
