// Exercise the real action handler with a transactional SQL test double; no live records or credentials.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import {createRequire} from "node:module";
import * as rules from "../lib/procureflow/expense-reconciliation-rules.ts";
const require=createRequire(import.meta.url);
const source=fs.readFileSync(new URL("../lib/procureflow/expense-reconciliation.ts",import.meta.url),"utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(paymentRows=[]){
 const row={id:11,creator_id:7,request_id:8,reconciliation_no:"TEST-ER",request_no:"TEST-PR",status:"Submitted",reviewer_role:"Procurement Manager",effective_procurement_manager_id:2,original_approved_amount:251000,actual_total:93750,explanation:"Supplier offered a documented discount",submitted_at:new Date("2026-12-09T10:59:50.779Z"),funding_type:"Unconfirmed",released_amount:0};
 const lines=[{actual_entered:true,actual_quantity:1,actual_unit_price:93750,budget_quantity:1,budget_unit_price:251000,actual_total:93750,note:"Supplier offered a discount",item_name:"Test item"}];
 const audit=[],notifications=[],refunds=[],proofs=[];
 const tx=async(parts,...args)=>{
  const q=parts.join("?").replace(/\s+/g," ").trim();
  if(q.startsWith("SELECT er.*")&&q.includes("FOR UPDATE OF er"))return [{...row}];
  if(q.startsWith("SELECT p.id,p.request_id,p.amount"))return paymentRows;
  if(q.startsWith("SELECT * FROM expense_reconciliation_items"))return lines;
  if(q.startsWith("SELECT COUNT(*)::int n FROM expense_reconciliation_evidence"))return [{n:1}];
  if(q.startsWith("SELECT COALESCE(SUM(amount)"))return [{verified:refunds.filter(f=>f.status==="Verified").reduce((a,f)=>a+f.amount,0),pending:refunds.filter(f=>f.status==="Submitted").reduce((a,f)=>a+f.amount,0)}];
  if(q.startsWith("SELECT pg_advisory_xact_lock"))return [];
  if(q.startsWith("SELECT id FROM expense_reconciliation_refunds"))return refunds.filter(f=>f.id!==args[0]&&["Submitted","Verified"].includes(f.status)&&(f.transfer_reference===args[1]||f.bank_credit_reference===args[2]));
  if(q.startsWith("SELECT * FROM expense_reconciliation_refunds"))return refunds.filter(f=>f.id===args[0]&&f.reconciliation_id===args[1]).map(f=>({...f}));
  if(q.startsWith("SELECT id FROM expense_reconciliation_evidence"))return proofs.filter(f=>f.refund_id===args[0]&&f.reconciliation_id===args[1]);
  if(q.startsWith("UPDATE expense_reconciliations SET status=?,reviewer_id=")){row.status=args[0];row.reviewer_id=args[1];return [];}
  if(q.startsWith("UPDATE expense_reconciliations SET funding_type=")){row.funding_type=args[0];row.released_amount=args[3];row.funding_verified_at=new Date();row.status=args[5];if(q.includes("funding_payment_id"))row.funding_payment_id=args[7];return [];}
  if(q.startsWith("UPDATE expense_reconciliations SET status=?,updated_at=NOW()")){row.status=args[0];return [];}
  if(q.startsWith("UPDATE expense_reconciliations SET status=?,completed_at=")){row.status=args[0];return [];}
  if(q.startsWith("INSERT INTO expense_reconciliation_refunds")){const f={id:refunds.length+1,reconciliation_id:args[0],amount:args[1],transfer_reference:args[2],transfer_date:args[3],submitted_by:args[5],status:"Submitted"};refunds.push(f);return [{id:f.id}];}
  if(q.startsWith("INSERT INTO expense_reconciliation_evidence")){proofs.push({id:proofs.length+1,reconciliation_id:args[0],refund_id:args[1]});return [];}
  if(q.startsWith("UPDATE expense_reconciliation_refunds SET status=")){const f=refunds.find(f=>f.id===args[5]);Object.assign(f,{status:args[0],reviewed_by:args[1],review_note:args[2],bank_credit_reference:args[3],bank_credit_date:args[4]});return [];}
  if(q.startsWith("INSERT INTO notifications")){notifications.push(args);return [];}
  if(q.startsWith("INSERT INTO expense_reconciliation_events")||q.startsWith("INSERT INTO workflow_events")||q.startsWith("INSERT INTO activity_logs")||q.startsWith("UPDATE notifications"))return [];
  throw Error("Unexpected SQL: "+q);
 };
 const db=()=>({begin:async fn=>fn(tx)});
 const mod={exports:{}};
 const load=name=>name==="@/lib/db"?{db}:name==="./audit"?{appendAuditEvent:async(_tx,event)=>audit.push(event)}:name==="./expense-reconciliation-rules"?rules:require(name);
 new Function("require","module","exports",js)(load,mod,mod.exports);
 return {row,refunds,audit,notifications,run:mod.exports.runExpenseReconciliationAction};
}
const pm={id:2,role:"Procurement Manager",username:"pm"},employee={id:7,role:"Facility Manager",username:"employee"},finance={id:3,role:"Finance",username:"finance"};
const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Lagos",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const file={fileName:"test.pdf",mimeType:"application/pdf",base64:Buffer.from("%PDF-1.4 test proof").toString("base64")};
const review={reconciliationId:11,submittedAt:"2026-12-09T10:59:50.779Z",reviewerRole:"Procurement Manager",decision:"approve",note:"Reviewed receipt"};
test("real server review handler accepts a valid under-budget report and sends it to Finance",async()=>{
 const f=fixture();
 await assert.rejects(f.run(pm,"review",{...review,submittedAt:"2026-12-08T00:00:00Z"}),/submission has changed/);
 await assert.rejects(f.run(employee,"review",review),/independent/);
 const result=await f.run(pm,"review",review);
 assert.equal(result.status,"Funding Verification Pending");assert.equal(f.row.status,result.status);
 assert.equal(f.audit.at(-1).action,"Expenses Verified");assert.ok(f.notifications.length>=2);
});
test("real server refund handlers require matching credit and prevent premature completion",async()=>{
 const f=fixture();await f.run(pm,"review",review);
 const funding=await f.run(finance,"funding",{reconciliationId:11,fundingType:"Employee Advance",releasedAmount:251000,reference:"ADV12345",note:"Verified actual bank transfer"});
 assert.equal(funding.status,"Refund Pending");assert.equal(f.row.released_amount,251000);
 const pay=(amount,reference)=>f.run(employee,"refund",{reconciliationId:11,amount,reference,date:today,file});
 await pay(100000,"test ref 001");
 await assert.rejects(pay(1000,"TESTREF001"),/already linked/);
 await assert.rejects(pay(58000,"TESTREF002"),/unreported balance/);
 await pay(57250,"TESTREF002");
 const credit=(id,bankAmount,bankReference)=>f.run(finance,"verify-refund",{reconciliationId:11,refundId:id,decision:"verify",note:"Matched bank statement",bankAmount,bankReference,bankDate:today});
 await assert.rejects(credit(1,99000,"CREDIT001"),/exactly match/);
 assert.equal((await credit(1,100000,"CREDIT001")).remaining,57250);
 assert.equal(f.row.status,"Refund Submitted");
 await assert.rejects(credit(2,57250,"CREDIT001"),/already linked/);
 assert.equal((await credit(2,57250,"CREDIT002")).status,"Completed");
 assert.equal(f.refunds.reduce((s,r)=>s+r.amount,0),157250);
 assert.equal(f.audit.at(-1).action,"Refund Verified by Finance");
});

test("review automatically links an attested original payment without Finance re-entry",async()=>{
 const f=fixture([{id:19,request_id:8,amount:"251000",currency:"NGN",status:"Paid",verification_status:"Verified",paid_by:3,paid_by_role:"Finance",payment_date:"2026-12-09",payment_reference:"BANK12345",payment_method:"Finance Mark Paid",payee_type:"Individual",payee_verified:"Finance Verified",payee_request_id:8,vendor_id:null,payee_vendor_id:null,funding_classification:"Employee Advance",funding_employee_id:7,funding_attested_at:"2026-12-09T12:00:00Z"}]);
 const result=await f.run(pm,"review",review);
 assert.equal(result.status,"Refund Pending");assert.equal(result.remaining,157250);assert.equal(f.row.released_amount,251000);assert.equal(f.row.funding_payment_id,19);assert.equal(f.audit.at(-1).action,"Funding linked from payment ledger");
});

test("employee can submit refund evidence before funding confirmation and Finance closes in one action",async()=>{
 const f=fixture();await f.run(pm,"review",review);
 const payment={reconciliationId:11,amount:157250,reference:"RETURN12345",date:today,file};
 await assert.rejects(f.run({...employee,id:8},"refund",payment),/originator|Access denied/);
 const sent=await f.run(employee,"refund",payment);
 assert.equal(sent.status,"Funding Verification Pending");assert.equal(f.row.funding_type,"Unconfirmed");assert.equal(f.refunds[0].status,"Submitted");assert.ok(f.notifications.some(a=>a.includes("Refund requires bank confirmation")));
 const credit={reconciliationId:11,refundId:sent.refundId,decision:"verify",note:"Matched bank statement",bankAmount:157250,bankReference:"CREDIT12345",bankDate:today};
 await assert.rejects(f.run(finance,"verify-refund",credit),/original employee advance/);
 await assert.rejects(f.run(finance,"verify-refund",{...credit,fundingType:"Employee Advance",releasedAmount:200000,fundingReference:"ADV12345",fundingNote:"Matched disbursement evidence"}),/exceeds the confirmed/);
 assert.equal(f.refunds[0].status,"Submitted");assert.equal(f.row.funding_type,"Unconfirmed");
 const result=await f.run(finance,"verify-refund",{...credit,fundingType:"Employee Advance",releasedAmount:251000,fundingReference:"ADV12345",fundingNote:"Matched original disbursement evidence"});
 assert.equal(result.status,"Completed");assert.equal(result.remaining,0);assert.equal(f.refunds[0].status,"Verified");
});
test("rejecting provisional proof does not close or establish an employee debt",async()=>{
 const f=fixture();await f.run(pm,"review",review);
 const r=await f.run(employee,"refund",{reconciliationId:11,amount:1000,reference:"RETURN12346",date:today,file});
 const result=await f.run(finance,"verify-refund",{reconciliationId:11,refundId:r.refundId,decision:"reject",note:"Bank credit not located"});
 assert.equal(result.status,"Funding Verification Pending");assert.equal(result.remaining,null);assert.equal(f.row.funding_type,"Unconfirmed");
});
test("pending provisional proof survives subsequent funding link",async()=>{
 const ledger=[];const f=fixture(ledger);await f.run(pm,"review",review);
 await f.run(employee,"refund",{reconciliationId:11,amount:157250,reference:"RETURN12347",date:today,file});
 ledger.push({id:19,request_id:8,amount:"251000",currency:"NGN",status:"Paid",verification_status:"Verified",paid_by:3,paid_by_role:"Finance",payment_date:today,payment_reference:"BANK12345",payment_method:"Finance Mark Paid",payee_type:"Individual",payee_verified:"Finance Verified",payee_request_id:8,vendor_id:null,payee_vendor_id:null,funding_classification:"Employee Advance",funding_employee_id:7,funding_attested_at:new Date()});
 assert.equal((await f.run(finance,"link-funding",{reconciliationId:11})).status,"Refund Submitted");
 assert.equal(f.refunds[0].status,"Submitted");
 assert.equal((await f.run(finance,"verify-refund",{reconciliationId:11,refundId:1,decision:"verify",note:"Matched bank statement",bankAmount:157250,bankReference:"CREDIT12347",bankDate:today})).status,"Completed");
});
