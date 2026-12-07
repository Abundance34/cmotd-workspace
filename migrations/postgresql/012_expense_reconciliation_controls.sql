-- Preserve deleted drafts and their evidence/events; allow a replacement draft.
BEGIN;
ALTER TABLE expense_reconciliations ADD COLUMN IF NOT EXISTS exception_approved_by BIGINT REFERENCES users(id);
ALTER TABLE expense_reconciliations ADD COLUMN IF NOT EXISTS exception_approved_at TIMESTAMPTZ;
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='expense_reconciliation_items' AND column_name='actual_entered') THEN
  ALTER TABLE expense_reconciliation_items ADD COLUMN actual_entered BOOLEAN NOT NULL DEFAULT FALSE;
  -- Nonzero historical amounts are evidence of entry; legacy zero lines require confirmation.
  UPDATE expense_reconciliation_items SET actual_entered=TRUE WHERE actual_quantity<>0 OR actual_unit_price<>0;
 END IF;
END $migration$;
CREATE UNIQUE INDEX IF NOT EXISTS ux_expense_reconciliations_active_request ON expense_reconciliations(request_id) WHERE status<>'Deleted Draft';
ALTER TABLE expense_reconciliations DROP CONSTRAINT IF EXISTS expense_reconciliations_request_id_key;
COMMIT;
