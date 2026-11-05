import { STATUS, REQUEST_NEXT_ROLE_BY_STATUS } from "../procureflow/workflow";
import { APPROVED_COMMITMENT_STATUSES, PAYMENT_REPORT_DATE, COMMITMENT_REPORT_DATE } from "../procureflow/financial-definitions";
import { authorize } from "./access";
import { AssistantError, mask, providerEvidence, spendingSchema, type Database, type Query, type Settings, type Evidence, type Row, type SpendingInput } from "./contracts";

const PENDING = [STATUS.SENT_REVIEW, STATUS.REVIEWED, STATUS.REQUIRES_SOURCING, STATUS.VENDOR_QUOTE_COLLECTION, STATUS.VENDOR_RECOMMENDATION,
  STATUS.SUBMITTED_APPROVAL, "Pending Approval", "Pending Approver/MD Approval", "Pending Procurement Manager Review", "Pending Procurement Review", "Pending Low-Value Approval"];
const PAYABLE = [...APPROVED_COMMITMENT_STATUSES, "Payment Approved", "Pending Payment"];
const KNOWN = new Set<string>([...Object.values(STATUS), ...PENDING, ...PAYABLE, "Accepted by Procurement Manager", "Vendor Recommendation Approved", "Pending Verification"]);
const safeStatus = (v: unknown) => KNOWN.has(String(v)) ? String(v) : "Unrecognised recorded status";
const timestamp = (v: unknown) => { const s = v instanceof Date ? v.toISOString() : String(v ?? ""); return /^[0-9T:+. Z-]{10,40}$/.test(s) ? s : null; };
const currency = (v: unknown) => /^[A-Z]{3}$/.test(String(v || "NGN")) ? String(v || "NGN") : "UNKNOWN";
const money = (v: unknown) => { const s = String(v ?? "0"); if (!/^-?\d+(\.\d+)?$/.test(s)) throw new AssistantError("A record has an invalid amount. Review the original report."); return s; };
const reqFields = "id,request_no,department_project,status,next_role,estimated_amount,created_at,updated_at";
const paymentFrom = `FROM payments p LEFT JOIN purchase_orders po ON po.id=p.po_id
  LEFT JOIN purchase_requests pr ON pr.id=COALESCE(p.request_id,po.request_id)
  LEFT JOIN vendors v ON v.id=p.vendor_id`;
const paymentFields = `SELECT p.id,p.payment_no,COALESCE(p.request_id,po.request_id) request_id,
  p.amount::text,p.currency,p.status,${PAYMENT_REPORT_DATE} report_date,pr.department_project,p.vendor_id,v.name vendor ${paymentFrom}`;
const requestRow = (r: Row) => ({ reference: `PR:${r.id}`, recordReference: mask(r.request_no, 80), department: mask(r.department_project, 100),
  status: safeStatus(r.status), statusRoute: REQUEST_NEXT_ROLE_BY_STATUS[r.status] ?? null,
  recordedNextRole: ["finance", "approver", "procurement_manager", "facility_manager", "auditor"].includes(r.next_role) ? r.next_role : null,
  estimatedAmount: money(r.estimated_amount), createdAt: timestamp(r.created_at), updatedAt: timestamp(r.updated_at) });
const paymentRow = (r: Row) => ({ reference: `PAY:${r.id}`, recordReference: mask(r.payment_no, 80),
  requestReference: r.request_id ? `PR:${r.request_id}` : null, amount: money(r.amount), currency: currency(r.currency),
  status: safeStatus(r.status), date: timestamp(r.report_date), department: mask(r.department_project, 100),
  vendor: mask(r.vendor, 100), vendorId: r.vendor_id == null ? null : Number(r.vendor_id) });

export function dates(start: string, end: string) {
  const valid = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  if (!valid(start) || !valid(end) || start > end || (Date.parse(end) - Date.parse(start)) / 86400000 > 366) throw new AssistantError("Choose valid ISO dates covering at most 367 days.", 400);
}

export class Records {
  evidence: Evidence[] = [];
  calls = 0;
  constructor(private database: Database, private tokenHash: string, private config: Settings, private signal?: AbortSignal) {}
  private async read(tool: string, period: string, fn: (q: Query) => Promise<Row>) {
    this.signal?.throwIfAborted();
    if (++this.calls > 5) throw new AssistantError("Tool limit reached. Ask a narrower question.");
    const facts = await this.database.transaction(true, async tx => {
      await authorize(tx, this.tokenHash, this.config);
      return fn({ query: async (text, params) => {
        this.signal?.throwIfAborted();
        const rows = await tx.query(text, params);
        this.signal?.throwIfAborted();
        return rows;
      } });
    });
    this.signal?.throwIfAborted();
    const evidence = { id: `E${this.evidence.length + 1}`, tool, period, retrievedAt: new Date().toISOString(), facts };
    this.evidence.push(evidence);
    return JSON.stringify(providerEvidence(evidence));
  }
  pending() {
    return this.read("pending_requests", "Current queues through retrieval time", async tx => {
      const requests = await tx.query(`SELECT ${reqFields} FROM purchase_requests WHERE status=ANY($1::text[]) ORDER BY created_at,id LIMIT 30`, [PENDING]);
      const payable = await tx.query(`SELECT ${reqFields} FROM purchase_requests WHERE status=ANY($1::text[]) ORDER BY created_at,id LIMIT 30`, [APPROVED_COMMITMENT_STATUSES]);
      const payments = await tx.query(paymentFields + " WHERE p.status=ANY($1::text[]) ORDER BY p.created_at,p.id LIMIT 30", [PAYABLE]);
      const [counts] = await tx.query(`SELECT
        (SELECT COUNT(*)::int FROM purchase_requests WHERE status=ANY($1::text[])) pending_requests,
        (SELECT COUNT(*)::int FROM purchase_requests WHERE status=ANY($2::text[])) approved_requests,
        (SELECT COUNT(*)::int FROM payments WHERE status=ANY($3::text[])) outstanding_payments`, [PENDING, APPROVED_COMMITMENT_STATUSES, PAYABLE]);
      return { counts, pendingRequests: requests.map(requestRow), approvedRequestQueue: payable.map(requestRow), outstandingPayments: payments.map(paymentRow),
        truncated: Object.values(counts).some(n => Number(n) > 30),
        limitations: "Queues overlap: do not add their counts or amounts. Admin oversight includes other roles. Routing is not approval authority; age alone does not establish why a delay occurred." };
    });
  }
  history(requestId: number) {
    if (!Number.isSafeInteger(requestId) || requestId < 1) throw new AssistantError("Use a positive request ID.", 400);
    return this.read("request_history", "Recorded request history through retrieval time", async tx => {
      const [r] = await tx.query(`SELECT ${reqFields} FROM purchase_requests WHERE id=$1`, [requestId]);
      if (!r) return { found: false, reference: `PR:${requestId}`, limitations: "No matching request recorded." };
      const events = await tx.query("SELECT id,event,status,created_at,COALESCE(note,'')<>'' note_recorded FROM workflow_events WHERE entity_type='Purchase Request' AND entity_id=$1 ORDER BY created_at DESC,id DESC LIMIT 31", [requestId]);
      const approvals = await tx.query("SELECT id,action,status_before,status_after,created_at,COALESCE(reason,'')<>'' reason_recorded FROM approval_history WHERE entity_type='Purchase Request' AND entity_id=$1 ORDER BY created_at DESC,id DESC LIMIT 31", [requestId]);
      const payments = await tx.query(paymentFields + " WHERE COALESCE(p.request_id,po.request_id)=$1 ORDER BY p.id DESC LIMIT 31", [requestId]);
      return { found: true, request: requestRow(r),
        events: events.slice(0, 30).map(r => ({ reference: `WF:${r.id}`, event: mask(r.event, 100), status: safeStatus(r.status), at: timestamp(r.created_at), noteRecorded: r.note_recorded })),
        approvals: approvals.slice(0, 30).map(r => ({ reference: `AH:${r.id}`, action: mask(r.action, 100), before: safeStatus(r.status_before), after: safeStatus(r.status_after), at: timestamp(r.created_at), reasonRecorded: r.reason_recorded })),
        payments: payments.slice(0, 30).map(paymentRow), truncated: [events, approvals, payments].some(r => r.length > 30),
        limitations: "Latest 30 entries per history. Free-form notes/reasons are withheld from AI. Status, timestamps and note-present flags do not establish a reason for delay. Review the original history for reasons." };
    });
  }
  spending(raw: SpendingInput) {
    const input = spendingSchema.parse(raw); dates(input.startDate, input.endDate);
    if (input.requestStatus && !KNOWN.has(input.requestStatus)) throw new AssistantError("Choose a recorded request status.", 400);
    return this.read("spending_summary", `${input.startDate} through ${input.endDate} (inclusive; recorded dates)`, async tx => {
      const params: unknown[] = [input.startDate, input.endDate];
      let where = ` WHERE p.status='Paid' AND (${PAYMENT_REPORT_DATE})::date BETWEEN $1::date AND $2::date`;
      for (const [column, value] of [["pr.department_project", input.department], ["p.vendor_id", input.vendorId], ["pr.status", input.requestStatus]] as const) {
        if (value !== null) { params.push(value); where += ` AND ${column}=$${params.length}`; }
      }
      const totals = await tx.query("SELECT COALESCE(p.currency,'NGN') currency,SUM(p.amount)::text amount,COUNT(*)::int count " + paymentFrom + where + " GROUP BY COALESCE(p.currency,'NGN') ORDER BY currency LIMIT 21", params);
      const refs = await tx.query(paymentFields + where + " ORDER BY p.id LIMIT 31", params);
      const cp: unknown[] = [input.startDate, input.endDate, APPROVED_COMMITMENT_STATUSES];
      let cw = ` WHERE pr.status=ANY($3::text[]) AND (${COMMITMENT_REPORT_DATE})::date BETWEEN $1::date AND $2::date`;
      for (const [column, value] of [["pr.department_project", input.department], ["pr.selected_vendor_id", input.vendorId], ["pr.status", input.requestStatus]] as const) {
        if (value !== null) { cp.push(value); cw += ` AND ${column}=$${cp.length}`; }
      }
      const conflicting = `(pr.payment_status='Paid' OR pr.paid_at IS NOT NULL OR EXISTS(SELECT 1 FROM payments x LEFT JOIN purchase_orders xp ON xp.id=x.po_id WHERE x.status='Paid' AND COALESCE(x.request_id,xp.request_id)=pr.id))`;
      const [commitment] = await tx.query(`SELECT COALESCE(SUM(pr.estimated_amount),0)::text gross,
        COALESCE(SUM(CASE WHEN ${conflicting} THEN 0 ELSE pr.estimated_amount END),0)::text unpaid,
        COUNT(*) FILTER(WHERE ${conflicting})::int conflicting_paid_requests,COUNT(*)::int count FROM purchase_requests pr` + cw, cp);
      const commitments = await tx.query("SELECT pr.id,pr.request_no,pr.estimated_amount::text,pr.status FROM purchase_requests pr" + cw + " ORDER BY pr.id LIMIT 31", cp);
      const breakdowns: Row = {};
      for (const [dimension, column] of Object.entries({ date: `(${PAYMENT_REPORT_DATE})::date::text`, department: "pr.department_project", vendorId: "p.vendor_id", status: "pr.status" })) {
        const groups = await tx.query(`SELECT ${column} label,COALESCE(p.currency,'NGN') currency,SUM(p.amount)::text amount,COUNT(*)::int count ` + paymentFrom + where + ` GROUP BY ${column},COALESCE(p.currency,'NGN') ORDER BY SUM(p.amount) DESC LIMIT 16`, params);
        breakdowns[dimension] = { groups: groups.slice(0, 15).map(r => ({ [dimension]: dimension === "status" ? safeStatus(r.label) : dimension === "department" ? mask(r.label, 100) : dimension === "date" ? timestamp(r.label) : r.label,
          currency: currency(r.currency), amount: money(r.amount), count: r.count })), truncated: groups.length > 15 };
      }
      return { paidSpendingByCurrency: totals.slice(0, 20).map(r => ({ currency: currency(r.currency), amount: money(r.amount), count: r.count })), currencyTotalsTruncated: totals.length > 20,
        reportGrossApprovedRequestEstimate: money(commitment.gross), unpaidRequestEstimate: money(commitment.unpaid), conflictingPaidRequestCount: commitment.conflicting_paid_requests,
        commitmentCurrency: "Unspecified in requests; the Income report displays estimates as NGN", commitmentCount: commitment.count,
        paymentReferences: refs.slice(0, 30).map(paymentRow), commitmentReferences: commitments.slice(0, 30).map(r => ({ reference: `PR:${r.id}`, recordReference: mask(r.request_no, 80), amount: money(r.estimated_amount), status: safeStatus(r.status) })),
        breakdowns, referenceListTruncated: refs.length > 30 || commitments.length > 30,
        definitions: "Paid spending matches Income: sum payments.status=Paid by payment date/creation date, once per payment. Gross request estimate matches Income approved statuses and approval/update/creation dates. Paid-linked/paid-flagged requests are excluded from unpaid estimates. Currencies stay separate.",
        limitations: "Do not add expenses, receipts or POs to payments. Estimates are not final liabilities. Totals cover all matches, references at most 30 and groups at most 15 per dimension. Filters use current linked request status; unlinked payments remain unallocated. Partial-payment balances are not inferred." };
    });
  }
  receipts() {
    return this.read("missing_receipts", "Paid payments through retrieval time", async tx => {
      // Covers the existing Finance receipt_id flag, the receipt workspace links,
      // and portable file metadata. Never opens document contents or file locations.
      const missing = ` WHERE p.status='Paid' AND NOT EXISTS(SELECT 1 FROM receipt_records r
        WHERE r.status<>'Superseded' AND NULLIF(r.file_path,'') IS NOT NULL
        AND (r.request_id IS NULL OR r.request_id=COALESCE(p.request_id,po.request_id))
        AND (r.payment_id IS NULL OR r.payment_id=p.id) AND (r.linked_payment_id IS NULL OR r.linked_payment_id=p.id)
        AND (r.id IN (p.receipt_id,p.proof_of_payment_receipt_id,p.vendor_receipt_id) OR r.payment_id=p.id OR r.linked_payment_id=p.id
          OR (r.payment_id IS NULL AND r.linked_payment_id IS NULL AND r.request_id=COALESCE(p.request_id,po.request_id))))`;
      const [count] = await tx.query("SELECT COUNT(*)::int count " + paymentFrom + missing);
      const rows = await tx.query(paymentFields + missing + " ORDER BY p.created_at,p.id LIMIT 30");
      const [report] = await tx.query("SELECT COUNT(*)::int count FROM payments WHERE status='Paid' AND receipt_id IS NULL");
      return { missingPaymentCount: count.count, financeReportPendingReceiptCount: report.count, payments: rows.map(paymentRow), truncated: count.count > 30,
        definitions: "Finance's Pending Receipt KPI uses paid payments with receipt_id IS NULL. Missing evidence additionally checks receipt-table links and nonempty file metadata, ignoring superseded or contradictory links.",
        limitations: "A missing receipt is not proof of non-payment. No new closure/category rule is imposed. Physical file availability and document authenticity are not checked. Paid request flags without payment rows require reconciliation." };
    });
  }
}
