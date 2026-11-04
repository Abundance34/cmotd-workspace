"""Four bounded, parameterized read tools. No SQL is accepted from the model."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
import json
import re

from core.workflow import (
    STATUSES,
    LEGACY_STATUS_ALIASES,
    normalize_status,
    next_role_for_status,
)
from core.financial_definitions import (
    APPROVED_COMMITMENT_PREDICATE,
    COMMITMENT_REPORT_DATE,
    PAYMENT_REPORT_DATE,
)
from services.completion_service import required_document_categories
from .access import authorize, read_connection, utc_now, AssistantUnavailable
from .privacy import mask_text, provider_projection

PENDING = (
    "Sent for Procurement Review",
    "Reviewed by Procurement",
    "Requires Sourcing",
    "Vendor Quote Collection",
    "Vendor Recommendation",
    "Submitted for Approval",
)
PENDING_RAW = PENDING + tuple(
    k for k, v in LEGACY_STATUS_ALIASES.items() if v in PENDING
)
PAYABLE = (
    "Approved",
    "Awaiting Payment",
    "Approved for Payment",
    "Payment Approved",
    "Pending Payment",
)
MAX_ROWS = 30


def amount(value):
    number = Decimal(str(value or 0))
    if not number.is_finite():
        raise AssistantUnavailable(
            "A financial record has an invalid amount; review the report."
        )
    return number


def money(value):
    return str(amount(value).quantize(Decimal("0.01")))


def status(value):
    return (
        value
        if value in set(STATUSES + list(LEGACY_STATUS_ALIASES) + list(PAYABLE))
        else "Unrecognised recorded status"
    )


def timestamp(value):
    text = str(value or "")
    # Never pass an arbitrary text field to the model as a timestamp.
    return text[:32] if re.fullmatch(r"[0-9T:+. Z-]{10,40}", text) else None


def period(start, end):
    try:
        first, last = date.fromisoformat(start), date.fromisoformat(end)
    except (ValueError, TypeError):
        raise ValueError("Use ISO dates YYYY-MM-DD.") from None
    if first > last or (last - first).days > 366:
        raise ValueError("Choose an ordered reporting period of at most 367 days.")
    return first.isoformat(), last.isoformat()


def _request(row):
    return {
        "reference": f"PR:{row['id']}",
        "record_reference": mask_text(row["request_no"], 80),
        "department": mask_text(row["department_project"], 100),
        "status": status(row["status"]),
        "canonical_status": status(normalize_status(row["status"])),
        "recorded_next_role": (
            row["next_role"]
            if row["next_role"]
            in {
                "approver",
                "procurement_manager",
                "finance",
                "auditor",
                "facility_manager",
            }
            else None
        ),
        "status_route": next_role_for_status(row["status"]),
        "estimated_amount": money(row["estimated_amount"]),
        "updated_at": timestamp(row["updated_at"]),
        "created_at": timestamp(row["created_at"]),
    }


REQUEST_FIELDS = "id, request_no, department_project, status, next_role, estimated_amount, created_at, updated_at"
PAYMENT_FROM = """FROM payments p
 LEFT JOIN purchase_orders po ON po.id=p.po_id
 LEFT JOIN purchase_requests pr ON pr.id=COALESCE(p.request_id,po.request_id)
 LEFT JOIN vendors v ON v.id=p.vendor_id"""


def _payment(row):
    return {
        "reference": f"PAY:{row['id']}",
        "record_reference": mask_text(row["payment_no"], 80),
        "request_reference": f"PR:{row['request_id']}" if row["request_id"] else None,
        "amount": money(row["amount"]),
        "currency": _currency(row["currency"]),
        "status": status(row["status"]),
        "date": timestamp(row["report_date"]),
        "department": mask_text(row["department_project"], 100),
        "vendor": mask_text(row["vendor"], 100),
        "vendor_id": row["vendor_id"],
    }


def _currency(raw):
    text = str(raw or "NGN")
    return text if re.fullmatch(r"[A-Z]{3}", text) else "UNKNOWN"


PAYMENT_FIELDS = f"""SELECT p.id,p.payment_no,COALESCE(p.request_id,po.request_id) request_id,
 p.amount,p.currency,p.status,COALESCE(p.payment_date,p.created_at) report_date,
 pr.department_project,p.vendor_id,v.name vendor {PAYMENT_FROM}"""


class Records:
    def __init__(self, token, settings):
        self._token = token
        self.settings = settings
        self.evidence = []
        self.calls = 0

    def _read(self, name, filters, callback):
        self.calls += 1
        if self.calls > self.settings.max_tool_calls:
            raise AssistantUnavailable(
                "The assistant reached its tool-call limit. Narrow the question."
            )
        with read_connection() as conn:
            authorize(self._token, self.settings, conn)
            payload = callback(conn)
        evidence = {
            "evidence_id": f"E{len(self.evidence)+1}",
            "tool": name,
            "retrieved_at": utc_now().isoformat(timespec="seconds"),
            "period": filters.get(
                "period", "Current snapshot; history through retrieval time"
            ),
            "filters": filters,
            "recorded_facts": payload,
        }
        self.evidence.append(evidence)
        return json.dumps(provider_projection(evidence), ensure_ascii=False)

    def pending_requests(self):
        def read(c):
            placeholders = ",".join("?" for _ in PENDING_RAW)
            rows = c.execute(
                f"SELECT {REQUEST_FIELDS} FROM purchase_requests WHERE status IN ({placeholders}) ORDER BY created_at,id LIMIT ?",
                (*PENDING_RAW, MAX_ROWS),
            ).fetchall()
            count = c.execute(
                f"SELECT COUNT(*) FROM purchase_requests WHERE status IN ({placeholders})",
                PENDING_RAW,
            ).fetchone()[0]
            payable = c.execute(
                f"SELECT {REQUEST_FIELDS} FROM purchase_requests WHERE {APPROVED_COMMITMENT_PREDICATE} ORDER BY created_at,id LIMIT ?",
                (MAX_ROWS,),
            ).fetchall()
            payable_count = c.execute(
                f"SELECT COUNT(*) FROM purchase_requests WHERE {APPROVED_COMMITMENT_PREDICATE}"
            ).fetchone()[0]
            ps = ",".join("?" for _ in PAYABLE)
            payments = c.execute(
                PAYMENT_FIELDS
                + f" WHERE p.status IN ({ps}) ORDER BY p.created_at,p.id LIMIT ?",
                (*PAYABLE, MAX_ROWS),
            ).fetchall()
            payment_count = c.execute(
                f"SELECT COUNT(*) FROM payments WHERE status IN ({ps})", PAYABLE
            ).fetchone()[0]
            return {
                "pending_requests_count": count,
                "pending_requests": [_request(r) for r in rows],
                "approved_request_queue_count": payable_count,
                "approved_requests": [_request(r) for r in payable],
                "outstanding_payment_count": payment_count,
                "outstanding_payments": [_payment(r) for r in payments],
                "row_limit_per_queue": MAX_ROWS,
                "truncated": any(
                    n > MAX_ROWS for n in [count, payable_count, payment_count]
                ),
                "limitations": "Queues overlap; do not add their counts or amounts. Admin oversight includes other roles. Age alone does not establish a reason for delay. Routing is recorded, not approval authority.",
            }

        return self._read("pending_requests", {}, read)

    def request_history(self, request_id: int):
        if type(request_id) is not int or request_id < 1:
            raise ValueError("Use a positive request ID.")

        def read(c):
            row = c.execute(
                f"SELECT {REQUEST_FIELDS} FROM purchase_requests WHERE id=?",
                (request_id,),
            ).fetchone()
            if not row:
                return {
                    "found": False,
                    "request_reference": f"PR:{request_id}",
                    "limitations": "No matching request recorded.",
                }
            events = c.execute(
                "SELECT id,event,status,created_at,CASE WHEN note IS NOT NULL AND note<>'' THEN 1 ELSE 0 END note_recorded FROM workflow_events WHERE entity_type='Purchase Request' AND entity_id=? ORDER BY created_at DESC,id DESC LIMIT 31",
                (request_id,),
            ).fetchall()
            approvals = c.execute(
                "SELECT id,action,status_before,status_after,created_at,CASE WHEN reason IS NOT NULL AND reason<>'' THEN 1 ELSE 0 END reason_recorded FROM approval_history WHERE entity_type='Purchase Request' AND entity_id=? ORDER BY created_at DESC,id DESC LIMIT 31",
                (request_id,),
            ).fetchall()
            payments = c.execute(
                PAYMENT_FIELDS
                + " WHERE COALESCE(p.request_id,po.request_id)=? ORDER BY p.id DESC LIMIT 31",
                (request_id,),
            ).fetchall()
            return {
                "found": True,
                "request": _request(row),
                "events": [
                    {
                        "reference": f"WF:{r['id']}",
                        "event": mask_text(r["event"], 120),
                        "status": status(r["status"]),
                        "at": timestamp(r["created_at"]),
                        "note_recorded": bool(r["note_recorded"]),
                    }
                    for r in events[:30]
                ],
                "approvals": [
                    {
                        "reference": f"AH:{r['id']}",
                        "action": mask_text(r["action"], 120),
                        "before": status(r["status_before"]),
                        "after": status(r["status_after"]),
                        "at": timestamp(r["created_at"]),
                        "reason_recorded": bool(r["reason_recorded"]),
                    }
                    for r in approvals[:30]
                ],
                "payments": [_payment(r) for r in payments[:30]],
                "truncated": any(len(r) > 30 for r in [events, approvals, payments]),
                "limitations": "Latest 30 entries per history. Free-form reasons/notes are withheld from AI; recorded timestamps and status do not establish why a delay occurred. Review the original history for reasons. Receipt/file contents are not inspected.",
            }

        return self._read("request_history", {"request_id": request_id}, read)

    def spending_summary(
        self,
        start_date: str,
        end_date: str,
        department: str | None = None,
        vendor_id: int | None = None,
        request_status: str | None = None,
    ):
        start_date, end_date = period(start_date, end_date)
        if department is not None and (not department.strip() or len(department) > 100):
            raise ValueError("Use an exact department of at most 100 characters.")
        if vendor_id is not None and (type(vendor_id) is not int or vendor_id < 1):
            raise ValueError("Use a positive vendor ID.")
        if request_status is not None and request_status not in STATUSES + list(
            LEGACY_STATUS_ALIASES
        ):
            raise ValueError("Use a recorded request status.")

        def read(c):
            where = " WHERE p.status='Paid' AND substr(CAST(COALESCE(p.payment_date,p.created_at) AS TEXT),1,10) BETWEEN ? AND ?"
            params = [start_date, end_date]
            if department is not None:
                where += " AND pr.department_project=?"
                params.append(department)
            if vendor_id is not None:
                where += " AND p.vendor_id=?"
                params.append(vendor_id)
            if request_status is not None:
                where += " AND pr.status=?"
                params.append(request_status)
            grouped = c.execute(
                "SELECT COALESCE(p.currency,'NGN') currency, SUM(p.amount) total, COUNT(*) count "
                + PAYMENT_FROM
                + where
                + " GROUP BY COALESCE(p.currency,'NGN') ORDER BY COALESCE(p.currency,'NGN') LIMIT 21",
                params,
            ).fetchall()
            rows = c.execute(
                PAYMENT_FIELDS + where + " ORDER BY p.id LIMIT 31", params
            ).fetchall()
            # Same status/date basis as Income. Keep gross estimate for reconciliation,
            # and do not call a request with a recorded payment an unpaid commitment.
            cw = f" WHERE pr.{APPROVED_COMMITMENT_PREDICATE} AND substr(CAST(COALESCE(pr.approved_at,pr.updated_at,pr.created_at) AS TEXT),1,10) BETWEEN ? AND ?"
            cp = [start_date, end_date]
            if department is not None:
                cw += " AND pr.department_project=?"
                cp.append(department)
            if vendor_id is not None:
                cw += " AND pr.selected_vendor_id=?"
                cp.append(vendor_id)
            if request_status is not None:
                cw += " AND pr.status=?"
                cp.append(request_status)
            paid_link = "EXISTS(SELECT 1 FROM payments x LEFT JOIN purchase_orders xp ON xp.id=x.po_id WHERE x.status='Paid' AND COALESCE(x.request_id,xp.request_id)=pr.id)"
            ambiguous = (
                f"({paid_link} OR pr.payment_status='Paid' OR pr.paid_at IS NOT NULL)"
            )
            totals = c.execute(
                f"""SELECT COALESCE(SUM(pr.estimated_amount),0) gross,
                COALESCE(SUM(CASE WHEN {ambiguous} THEN 0 ELSE pr.estimated_amount END),0) unpaid,
                SUM(CASE WHEN {ambiguous} THEN 1 ELSE 0 END) conflicts, COUNT(*) count
                FROM purchase_requests pr {cw}""",
                cp,
            ).fetchone()
            commitments = c.execute(
                "SELECT pr.id,pr.request_no,pr.estimated_amount,pr.status FROM purchase_requests pr"
                + cw
                + " ORDER BY pr.id LIMIT 31",
                cp,
            ).fetchall()
            breakdowns = {}
            dimensions = {
                "recorded_date": (
                    "substr(CAST(COALESCE(p.payment_date,p.created_at) AS TEXT),1,10)",
                    "date",
                ),
                "department": ("pr.department_project", "department"),
                "vendor": ("p.vendor_id", "vendor_id"),
                "request_status": ("pr.status", "status"),
            }
            for dimension, (expression, key) in dimensions.items():
                groups = c.execute(
                    f"SELECT {expression} label, COALESCE(p.currency,'NGN') currency, SUM(p.amount) total, COUNT(*) count "
                    + PAYMENT_FROM
                    + where
                    + f" GROUP BY {expression},COALESCE(p.currency,'NGN') ORDER BY SUM(p.amount) DESC LIMIT 16",
                    params,
                ).fetchall()
                breakdowns[dimension] = {
                    "groups": [
                        {
                            key: (
                                status(r["label"])
                                if key == "status"
                                else (
                                    timestamp(r["label"])
                                    if key == "date"
                                    else (
                                        mask_text(r["label"], 100)
                                        if key == "department"
                                        else r["label"]
                                    )
                                )
                            ),
                            "currency": _currency(r["currency"]),
                            "amount": money(r["total"]),
                            "count": r["count"],
                        }
                        for r in groups[:15]
                    ],
                    "truncated": len(groups) > 15,
                }
            return {
                "paid_breakdowns": breakdowns,
                "paid_spending_by_currency": [
                    {
                        "currency": _currency(r["currency"]),
                        "amount": money(r["total"]),
                        "count": r["count"],
                    }
                    for r in grouped[:20]
                ],
                "currency_totals_truncated": len(grouped) > 20,
                "payment_references": [_payment(r) for r in rows[:30]],
                "report_gross_approved_request_estimate": money(totals["gross"]),
                "unpaid_request_estimate": money(totals["unpaid"]),
                "commitment_currency": "Unspecified in request estimates; displayed as NGN by existing Income report",
                "commitment_count": totals["count"],
                "conflicting_paid_request_count": totals["conflicts"] or 0,
                "commitment_references": [
                    {
                        "reference": f"PR:{r['id']}",
                        "record_reference": mask_text(r["request_no"], 80),
                        "amount": money(r["estimated_amount"]),
                        "status": status(r["status"]),
                    }
                    for r in commitments[:30]
                ],
                "reference_list_truncated": len(rows) > 30 or len(commitments) > 30,
                "definitions": {
                    "paid_date": PAYMENT_REPORT_DATE,
                    "commitment_date": COMMITMENT_REPORT_DATE,
                    "status_filter": "Current linked request status; standalone payments excluded when this filter is set.",
                    "paid": "SUM(payments.amount) where status=Paid, once per payment; never add expenses, receipts or POs.",
                    "commitments": "Income report approved request estimates. Paid/conflicting requests excluded from unpaid estimate; gross retained for reconciliation. No arithmetic between currencies or between estimates and payments.",
                },
                "limitations": "Totals include all matching rows, references show at most 30. Unknown departments/vendors remain unallocated. Standalone unpaid payments and unlinked POs are separate queues, not added to request estimates. Currency-less request estimates are not verified final liabilities.",
            }

        return self._read(
            "spending_summary",
            {
                "period": f"{start_date} through {end_date} (inclusive; recorded dates)",
                "department": department,
                "vendor_id": vendor_id,
                "request_status": request_status,
            },
            read,
        )

    def missing_receipts(self):
        categories = required_document_categories()

        def read(c):
            # Presence follows completion's category/status/file-path rules. No file
            # bodies or arbitrary paths are opened; storage availability is unknown.
            expressions = []
            params = []
            for category in categories:
                expressions.append(
                    """NOT EXISTS(SELECT 1 FROM receipt_records r
                    WHERE r.document_category=? AND r.status<>'Superseded' AND r.file_path IS NOT NULL AND r.file_path<>''
                    AND (r.request_id=COALESCE(p.request_id,po.request_id) OR (r.request_id IS NULL AND COALESCE(p.request_id,po.request_id) IS NULL))
                    AND ((r.payment_id=p.id OR r.linked_payment_id=p.id)
                      OR (r.payment_id IS NULL AND r.linked_payment_id IS NULL AND r.request_id IS NOT NULL)))"""
                )
                params.append(category)
            condition = " WHERE p.status='Paid' AND (" + " OR ".join(expressions) + ")"
            count = c.execute(
                "SELECT COUNT(*) " + PAYMENT_FROM + condition, params
            ).fetchone()[0]
            rows = c.execute(
                PAYMENT_FIELDS + condition + " ORDER BY p.created_at,p.id LIMIT 30",
                params,
            ).fetchall()
            items = []
            for row in rows:
                found = c.execute(
                    """SELECT DISTINCT document_category FROM receipt_records WHERE status<>'Superseded' AND file_path IS NOT NULL AND file_path<>'' AND (request_id=? OR (request_id IS NULL AND CAST(? AS BIGINT) IS NULL)) AND (payment_id=? OR linked_payment_id=? OR (payment_id IS NULL AND linked_payment_id IS NULL AND request_id IS NOT NULL))""",
                    (row["request_id"], row["request_id"], row["id"], row["id"]),
                ).fetchall()
                item = _payment(row)
                item["missing_categories"] = [
                    k for k in categories if k not in {r[0] for r in found}
                ]
                items.append(item)
            return {
                "missing_payment_count": count,
                "payments": items,
                "required_categories": list(categories),
                "truncated": count > 30,
                "limitations": "Missing recorded required documents, not proof of non-payment. Uses current completion categories; ignores superseded/empty-path documents. Physical file availability and legacy receipt_id-only links are not verified. Paid request flags without payment rows require reconciliation in the request history.",
            }

        return self._read("missing_receipts", {}, read)
