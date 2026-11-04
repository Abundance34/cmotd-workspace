"use client";
import { useEffect, useRef, useState } from "react";
import { Sparkles, Search, ClipboardList, ReceiptText, BarChart3, Send, Trash2 } from "lucide-react";
import type { Evidence, Result, Submission } from "@/lib/assistant/contracts";
import "./ai-assistant.css";

type Availability = { available: boolean; aiReady: boolean; scope: string; dailyLimit: number };
type Exchange = { question: string; result: Result };
function Table({ rows }: { rows: Record<string, any>[] }) {
  if (!rows.length) return <p className="ai-muted">No matching records.</p>;
  const columns = Object.keys(rows[0]).slice(0, 9);
  return <div className="table-wrap"><table className="data-table"><thead><tr>{columns.map(k => <th key={k}>{k.replace(/([A-Z])/g, " $1")}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={r.reference ?? i}>{columns.map(k => <td key={k}>{r[k] == null ? "—" : typeof r[k] === "object" ? JSON.stringify(r[k]) : String(r[k])}</td>)}</tr>)}</tbody></table></div>;
}
export function EvidenceCard({ evidence }: { evidence: Evidence }) {
  const f = evidence.facts;
  const metrics = f.counts ?? (evidence.tool === "spending_summary" ? { "Gross approved estimate": f.reportGrossApprovedRequestEstimate, "Unpaid request estimate": f.unpaidRequestEstimate, "Paid request conflicts": f.conflictingPaidRequestCount } : evidence.tool === "missing_receipts" ? { "Missing receipt evidence": f.missingPaymentCount, "Finance pending receipt KPI": f.financeReportPendingReceiptCount } : {});
  return <section className="ai-evidence"><header><strong>{evidence.id} · {evidence.tool.replaceAll("_", " ")}</strong><span>Recorded facts</span></header>
    <p className="ai-muted">Period: {evidence.period}<br/>Retrieved: {evidence.retrievedAt}</p>
    {Object.keys(metrics).length > 0 && <div className="ai-metrics">{Object.entries(metrics).map(([label, value]) => <div key={label}><span>{label.replaceAll("_", " ")}</span><strong>{String(value ?? "—")}</strong></div>)}</div>}
    {f.paidSpendingByCurrency && <><h4>Paid spending — currencies kept separate</h4><Table rows={f.paidSpendingByCurrency}/><p className="ai-muted">{f.commitmentCurrency}</p></>}
    {f.request && <Table rows={[f.request]}/>}
    {f.found === false && <p>No matching request was recorded for {f.reference}.</p>}
    <p className="ai-muted">{f.limitations}</p>
    {(f.truncated || f.referenceListTruncated || f.currencyTotalsTruncated) && <p className="ai-notice">Lists are limited. Use narrower filters; displayed totals cover all matching records.</p>}
    <details><summary>View record references and details</summary>
      {Object.entries(f).filter(([, v]) => Array.isArray(v)).map(([name, rows]) => <section key={name}><h4>{name.replace(/([A-Z])/g, " $1")}</h4><Table rows={rows as any[]}/></section>)}
      {f.breakdowns && Object.entries(f.breakdowns).map(([name, value]: [string, any]) => <section key={name}><h4>Paid spending by {name}</h4><Table rows={value.groups}/>{value.truncated && <p>Showing the largest 15 groups.</p>}</section>)}
      {f.definitions && <p className="ai-muted">{f.definitions}</p>}
    </details>
  </section>;
}

export function AIAssistant() {
  const [access, setAccess] = useState<Availability | null>(null);
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState(""); const [messages, setMessages] = useState<Exchange[]>([]);
  const [requestId, setRequestId] = useState(""); const [department, setDepartment] = useState("");
  const [vendorId, setVendorId] = useState(""); const [requestStatus, setRequestStatus] = useState("");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const [startDate, setStartDate] = useState(today.slice(0, 7) + "-01"); const [endDate, setEndDate] = useState(today);
  const scopeRef = useRef(""); const running = useRef(false);
  useEffect(() => {
    let alive = true;
    async function check() {
      try {
        const response = await fetch("/api/assistant", { cache: "no-store" });
        const value = await response.json(); if (!alive) return;
        if (!response.ok) { setAccess(null); setMessages([]); scopeRef.current = ""; setError(value.error || "The assistant is unavailable."); return; }
        if (scopeRef.current && scopeRef.current !== value.scope) setMessages([]);
        scopeRef.current = value.scope; setAccess(value);
      } catch { if (alive) { setAccess(null); setMessages([]); setError("The assistant is temporarily unavailable."); } }
    }
    void check(); const timer = window.setInterval(check, 30000);
    window.addEventListener("focus", check);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener("focus", check); };
  }, []);
  async function ask(mode: Submission["mode"]) {
    if (running.current || !access) return;
    running.current = true; setBusy(true); setError("");
    const previousQuestions = messages.filter(m => m.result.mode === "ai").slice(-2).map(m => m.question);
    const body: Submission = { runId: crypto.randomUUID(), mode, ...(mode === "ai" ? { question, previousQuestions } : mode === "history" ? { requestId: Number(requestId) } : mode === "spending" ? { spending: { startDate, endDate, department: department.trim() || null, vendorId: vendorId ? Number(vendorId) : null, requestStatus: requestStatus.trim() || null } } : {}) };
    try {
      const response = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) { if ([401,403,404].includes(response.status)) { setMessages([]); setAccess(null); } throw new Error(result.error || "The request could not finish."); }
      const label = mode === "ai" ? question : mode === "history" ? `Investigate PR:${requestId}` : mode === "spending" ? `Spending: ${startDate} to ${endDate}` : mode === "attention" ? "What needs my attention today?" : "Missing receipts";
      setMessages(old => [...(result.scope === scopeRef.current ? old : []), { question: label, result }].slice(-6));
      scopeRef.current = result.scope; if (mode === "ai") setQuestion("");
    } catch (e) { setError(e instanceof Error ? e.message : "The request could not finish. It will not be retried automatically."); }
    finally { running.current = false; setBusy(false); }
  }
  return <div className="ai-assistant">
    <div className="ai-intro"><div className="ai-symbol"><Sparkles size={24}/></div><div><h3>Your procurement briefing</h3><p>Check recorded facts, investigate requests, and prepare drafts for review.</p></div><span className="status-pill">Read only</span></div>
    {error && <p className="action-message error" role="alert">{error}</p>}
    {!access ? <p className="ai-muted">Checking assistant access…</p> : <>
      {!access.aiReady && <div className="ai-notice"><strong>AI connection needs setup</strong><p>Your verified record views are ready. AI-written answers and drafts become available after OPENAI_API_KEY is configured securely in Vercel.</p></div>}
      <div className="ai-quick"><button className="row-action-button" disabled={busy} onClick={() => void ask("attention")}><ClipboardList size={16}/> What needs attention today?</button><button className="row-action-button" disabled={busy} onClick={() => void ask("receipts")}><ReceiptText size={16}/> Missing receipts</button></div>
      <form className="ai-question" onSubmit={e => { e.preventDefault(); void ask("ai"); }}><label htmlFor="ai-question">Ask your assistant</label><textarea id="ai-question" value={question} onChange={e => setQuestion(e.target.value)} maxLength={2000} rows={3} disabled={!access.aiReady || busy} placeholder="Prepare a management update for this month, or draft a follow-up for request ID 42."/>
        <div><small>Use record IDs and dates. Keep bank details, credentials and private personal information out of questions.</small><button className="primary-button" disabled={!access.aiReady || busy || !question.trim()}><Send size={15}/> {busy ? "Checking records…" : "Ask assistant"}</button></div></form>
      <div className="ai-record-controls"><form onSubmit={e => { e.preventDefault(); void ask("history"); }}><h4>Investigate a request</h4><label htmlFor="ai-request">Request database ID</label><input id="ai-request" type="number" min="1" required value={requestId} onChange={e => setRequestId(e.target.value)}/><button className="row-action-button" disabled={busy}><Search size={15}/> Read history</button></form>
        <form onSubmit={e => { e.preventDefault(); void ask("spending"); }}><h4>Spending summary</h4><div className="ai-filters"><label>From<input type="date" required value={startDate} onChange={e => setStartDate(e.target.value)}/></label><label>Through<input type="date" required value={endDate} onChange={e => setEndDate(e.target.value)}/></label><label>Department<input value={department} onChange={e => setDepartment(e.target.value)} maxLength={100} placeholder="All departments"/></label><label>Vendor ID<input type="number" min="1" value={vendorId} onChange={e => setVendorId(e.target.value)} placeholder="All vendors"/></label><label>Current request status<input value={requestStatus} onChange={e => setRequestStatus(e.target.value)} maxLength={80} placeholder="All statuses"/></label></div><button className="row-action-button" disabled={busy}><BarChart3 size={15}/> Calculate from records</button></form></div>
      <div className="ai-history-heading"><small>Up to {access.dailyLimit} requests per UTC day · last six exchanges in this page only</small><button className="row-action-button" disabled={busy} onClick={() => setMessages([])}><Trash2 size={14}/> Clear conversation</button></div>
      <div aria-live="polite">{messages.map((message, i) => <article className="ai-exchange" key={i}><h3>{message.question}</h3>{message.result.error && <p role="alert" className="action-message error">{message.result.error}</p>}
        {message.result.answer && <>{(["summary", "interpretations", "drafts"] as const).map(key => message.result.answer![key].length > 0 && <section key={key}><h4>{key === "summary" ? "Summary from records — AI wording" : key === "interpretations" ? "Interpretations — review required" : "Follow-up drafts — not sent"}</h4>{message.result.answer![key].map((item, j) => <p className="ai-prose" key={j}>{item.text} <small>[{item.evidenceIds.join(", ")}]</small></p>)}</section>)}{message.result.answer.limitations.map((text, j) => <p className="ai-muted ai-prose" key={j}>{text}</p>)}</>}
        {message.result.evidence.map(evidence => <EvidenceCard key={evidence.id} evidence={evidence}/>)}</article>)}</div>
    </>}
  </div>;
}
