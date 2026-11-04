"""Definitions shared by Income reporting and the personal assistant.

These preserve the existing report's semantics. Request estimates are not cash
payments, and a status-only estimate can require reconciliation.
"""

PAID_PAYMENT_PREDICATE = "status='Paid'"
APPROVED_COMMITMENT_PREDICATE = (
    "status IN ('Approved','Awaiting Payment','Approved for Payment')"
)
PAYMENT_REPORT_DATE = "COALESCE(payment_date,created_at)"
COMMITMENT_REPORT_DATE = "COALESCE(approved_at,updated_at,created_at)"
