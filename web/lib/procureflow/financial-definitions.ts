// Current Income report definitions. Estimates are not settled cash spending.
export const APPROVED_COMMITMENT_STATUSES = ["Approved", "Awaiting Payment", "Approved for Payment"];
export const PAYMENT_REPORT_DATE = "COALESCE(p.payment_date::timestamp,p.created_at)";
export const COMMITMENT_REPORT_DATE = "COALESCE(pr.approved_at,pr.updated_at,pr.created_at)";
