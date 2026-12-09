import { createHash, randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth";
import { appendAuditEvent } from "./audit";
import { validateExpenseLines, budgetVariance, canWithdrawExpense, sameSubmission, refundBalances, refundState, normalizeRefundReference, validateBankCredit, resolveRecordedFunding } from "./expense-reconciliation-rules";

const EMPLOYEE_ROLES = ["Facility Manager","ICT","Logistics Officer","Procurement Manager"];
const OBSERVER_ROLES = ["Finance","Approver","Admin","Auditor"];
const EDITABLE = ["Draft","Returned for Correction"];
const CLOSED = ["Savings Recorded","Completed","Rejected"];
const APPROVED_REQUEST = ["Approved","Approved for Payment","Awaiting Payment","PO Created","Paid","Completed","Closed","Payment Approved","Sent to Vendor","Vendor Recommendation Approved"];
const FILE_TYPES = new Set(["application/pdf","image/png","image/jpeg","image/webp"]);
const MAX_FILE = 2_500_000;

function clean(v:unknown,max=1500){return String(v??"").trim().replace(/\s+/g," ").slice(0,max);}
function id(v:unknown){const n=Number(v);if(!Number.isSafeInteger(n)||n<=0)throw new Error("Choose a valid reconciliation or request.");return n;}
function amount(v:unknown,label="amount"){const n=Number(v);if(!Number.isFinite(n)||n<0||Math.round(n*100)!==n*100&&Math.abs(n*100-Math.round(n*100))>0.00001)throw new Error("Enter a valid non-negative "+label+" (up to 2 decimal places).");return Math.round(n*100)/100;}
function quantity(v:unknown){const n=Number(v);if(!Number.isFinite(n)||n<0||n>1000000||Math.abs(n*10000-Math.round(n*10000))>0.0001)throw new Error("Enter a valid actual quantity.");return n;}
function reason(v:unknown){const s=clean(v,1200);if(s.length<8)throw new Error("Please enter a clear reason of at least 8 characters.");return s;}
function canCreate(user:CurrentUser){return EMPLOYEE_ROLES.includes(user.role);}
function reviewerRole(user:CurrentUser){return user.role==="Procurement Manager"?"Approver":"Procurement Manager";}
function accessible(user:CurrentUser,r:any){
  if(r.status==="Deleted Draft")return user.role==="Admin"||user.role==="Auditor";
  if(user.role==="Finance"||user.role==="Admin"||user.role==="Auditor"||user.role==="Approver")return true;
  if(user.role==="Procurement Manager")return Number(r.creator_id)===user.id||(r.status!=="Deleted Draft"&&Number(r.effective_procurement_manager_id)===user.id);
  return Number(r.creator_id)===user.id;
}
async function event(tx:any,user:CurrentUser,r:any,action:string,afterStatus:string,note=""){
 await tx`INSERT INTO expense_reconciliation_events(reconciliation_id,actor_id,action,before_status,after_status,note) VALUES (${r.id},${user.id},${action},${r.status},${afterStatus},${note||null})`;
 await tx`INSERT INTO workflow_events(entity_type,entity_id,event,status,note,user_id,created_at) VALUES ('Expense Reconciliation',${r.id},${action},${afterStatus},${note||null},${user.id},NOW())`;
 await tx`INSERT INTO activity_logs(user_id,role,action,entity_type,entity_id,public_summary,private_details,visibility_scope,related_user_id,created_at) VALUES (${user.id},${user.role},${action},'Expense Reconciliation',${r.id},${action+" — "+r.reconciliation_no},${note||null},'workflow',${r.creator_id},NOW())`;
 await appendAuditEvent(tx,{action,entityType:"Expense Reconciliation",entityId:Number(r.id),entityReference:r.reconciliation_no,actorUserId:user.id,actorUsername:user.username,actorRole:user.role,beforeValues:{status:r.status},afterValues:{status:afterStatus},reasonOrComment:note||action,source:"nextjs"});
}
async function notify(tx:any,who:"creator"|"procurement"|"approver"|"finance",r:any,title:string,message:string){
 const target=who==="creator"?Number(r.creator_id):who==="procurement"?Number(r.effective_procurement_manager_id)||null:null;
 if(who==="procurement"&&!target){
  await tx`INSERT INTO notifications(user_id,role,title,message,entity_type,entity_id,is_read,popup_shown,importance,delivery_channel,push_sent,email_sent,action_label,section_target,created_at)
  VALUES (NULL,'Admin','Expense reconciliation needs reviewer assignment',${r.reconciliation_no+" — original request needs an active Procurement Manager."},'Expense Reconciliation',${r.id},FALSE,FALSE,'Normal','in_app',FALSE,FALSE,'Open','Expense Reconciliation',NOW())`;
  return;
 }
 const role=who==="procurement"&&target?null:who==="approver"?"Approver":who==="finance"?"Finance":null;
 await tx`INSERT INTO notifications(user_id,role,title,message,entity_type,entity_id,is_read,popup_shown,importance,delivery_channel,push_sent,email_sent,action_label,section_target,created_at)
 VALUES (${target},${role},${title},${message},'Expense Reconciliation',${r.id},FALSE,FALSE,'Normal','in_app',FALSE,FALSE,'Open','Expense Reconciliation',NOW())`;
}
function uploadFile(input:any){
 if(!input||typeof input!=="object")throw new Error("Choose a supporting PDF or image.");
 const mimeType=clean(input.mimeType,120);
 if(!FILE_TYPES.has(mimeType))throw new Error("Only PDF, JPG, PNG and WebP evidence files are supported.");
 const fileName=clean(input.fileName,170)||"evidence";
 const base64=String(input.base64||"").replace(/^data:[^;]+;base64,/,"").replace(/\s/g,"");
 if(!base64||base64.length>MAX_FILE*1.4+128||!/^[A-Za-z0-9+/]+={0,2}$/.test(base64))throw new Error("Invalid or oversized evidence file.");
 const bytes=Buffer.from(base64,"base64");
 if(bytes.length<8||bytes.length>MAX_FILE)throw new Error("Each evidence file must be under 2.5 MB.");
 const pdf=bytes.subarray(0,5).toString()==="%PDF-";
 const png=bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a";
 const jpg=bytes[0]===255&&bytes[1]===216;
 const webp=bytes.subarray(0,4).toString()==="RIFF"&&bytes.subarray(8,12).toString()==="WEBP";
 if(!(mimeType==="application/pdf"&&pdf||mimeType==="image/png"&&png||mimeType==="image/jpeg"&&jpg||mimeType==="image/webp"&&webp))throw new Error("The selected file does not match its declared format.");
 return {fileName,mimeType,base64,bytes:bytes.length,checksum:createHash("sha256").update(bytes).digest("hex")};
}
async function getRow(tx:any,idValue:number){const rows=await tx<any[]>`SELECT er.*,pr.request_no,pr.assigned_procurement_manager_id,COALESCE((SELECT u.id FROM users u WHERE u.id=pr.assigned_procurement_manager_id AND u.role='Procurement Manager' AND u.is_active=TRUE),(SELECT MIN(u.id) FROM users u WHERE u.role='Procurement Manager' AND u.is_active=TRUE HAVING COUNT(*)=1)) effective_procurement_manager_id FROM expense_reconciliations er JOIN purchase_requests pr ON pr.id=er.request_id WHERE er.id=${idValue} FOR UPDATE OF er`;if(!rows[0])throw new Error("Reconciliation not found.");return rows[0];}
async function setStatus(tx:any,r:any,status:string,extra?:string){await tx`UPDATE expense_reconciliations SET status=${status},updated_at=NOW() WHERE id=${r.id}`;}
async function totals(tx:any,r:any){
 const rows=await tx<any[]>`SELECT COALESCE(SUM(actual_total),0) total FROM expense_reconciliation_items WHERE reconciliation_id=${r.id}`;
 return amount(rows[0]?.total||0);
}
async function notifyOversight(tx:any,r:any,title:string,message:string){
 if(r.effective_procurement_manager_id&&Number(r.effective_procurement_manager_id)!==Number(r.creator_id))await notify(tx,"procurement",r,title,message);
 else if(r.reviewer_role==="Approver")await notify(tx,"approver",r,title,message);
}
function lagosToday(){return new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Lagos",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
async function assertUnusedRefundReference(tx:any,reference:string,excludeId:number=0){
 const matches=await tx<any[]>`SELECT id FROM expense_reconciliation_refunds WHERE id<>${excludeId} AND status IN ('Submitted','Verified') AND (upper(regexp_replace(transfer_reference,'[[:space:]]','','g'))=${reference} OR upper(regexp_replace(COALESCE(bank_credit_reference,''),'[[:space:]]','','g'))=${reference}) LIMIT 1`;
 if(matches.length)throw new Error("This bank reference is already linked to another pending or verified refund.");
}
async function recordedFunding(tx:any,r:any){
 const payments=await tx<any[]>`SELECT p.id,p.request_id,p.amount,p.currency,p.status,p.verification_status,p.paid_by,u.role paid_by_role,p.payment_date,p.payment_reference,p.payment_method,p.vendor_id,p.funding_classification,p.funding_employee_id,p.funding_attested_at,d.payee_type,d.verification_status payee_verified,d.purchase_request_id payee_request_id,d.vendor_id payee_vendor_id FROM payments p LEFT JOIN users u ON u.id=p.paid_by LEFT JOIN payment_payee_details d ON d.id=p.payee_detail_id WHERE p.request_id=${r.request_id} AND COALESCE(p.status,'') NOT IN ('Cancelled','Rejected','Void','Voided') ORDER BY p.id`;
 return resolveRecordedFunding(payments,Number(r.request_id),Number(r.creator_id),Number(r.original_approved_amount),Number(r.actual_total));
}
async function applyRecordedFunding(tx:any,user:CurrentUser,r:any){
 const result=await recordedFunding(tx,r);
 if(!result)return null;
 const funds=await paid(tx,r);
 if(result.type!=="Employee Advance"&&(funds.pending>0||funds.verified>0))return null;
 if(result.type==="Employee Advance"){
  if(funds.verified>result.due)return null;
  result.status=refundState(result.due-funds.verified,funds.pending,funds.verified);
 }
 const note="Automatically linked verified payment ledger #"+result.paymentId+"; original recording officer "+result.paidBy+".";
 await tx`UPDATE expense_reconciliations SET funding_type=${result.type},funding_reference=${result.reference},funding_note=${note},released_amount=${result.released},funding_verified_at=NOW(),finance_verified_by=${result.paidBy},status=${result.status},completed_at=${CLOSED.includes(result.status)?new Date().toISOString():null},funding_payment_id=${result.paymentId},updated_at=NOW() WHERE id=${r.id}`;
 await event(tx,user,r,"Funding linked from payment ledger",result.status,note+" Advance NGN "+result.released.toFixed(2)+"; refund due NGN "+result.due.toFixed(2)+".");
 await tx`UPDATE notifications SET is_read=TRUE,popup_shown=TRUE WHERE entity_type='Expense Reconciliation' AND entity_id=${r.id} AND title='Expense report awaiting Finance verification' AND is_read=FALSE`;
 await notify(tx,"creator",r,result.due>0?"Unused funds to return":"Expense reconciliation finalized",r.reconciliation_no+" — "+result.status+(result.due>0?" — NGN "+result.due.toFixed(2)+" outstanding":""));
 await notifyOversight(tx,r,"Expense funding linked",r.reconciliation_no+" — "+result.status+(result.due>0?" — NGN "+result.due.toFixed(2)+" refund due":""));
 return {id:Number(r.id),status:result.status,remaining:result.due-funds.verified,fundingSource:"Payment Ledger",released:result.released,type:result.type};
}
// Called after the original payment transaction commits. Do not lock payment rows while holding reconciliation locks.
export async function linkFundingAfterPayment(user:CurrentUser,requestId:number){
 if(!["Finance","Admin"].includes(user.role))throw new Error("Only Finance or Admin may record payment funding.");
 const sql=db();
 return sql.begin(async tx=>{
  const rows=await tx<any[]>`SELECT id FROM expense_reconciliations WHERE request_id=${requestId} AND status='Funding Verification Pending' LIMIT 1`;
  if(!rows[0])return null;
  const r=await getRow(tx,Number(rows[0].id));
  if(r.status!=="Funding Verification Pending")return null;
  return applyRecordedFunding(tx,user,r);
 });
}
async function paid(tx:any,r:any){
 const rows=await tx<any[]>`SELECT COALESCE(SUM(amount) FILTER(WHERE status='Verified'),0) verified,COALESCE(SUM(amount) FILTER(WHERE status='Submitted'),0) pending FROM expense_reconciliation_refunds WHERE reconciliation_id=${r.id}`;
 return {verified:amount(rows[0]?.verified||0),pending:amount(rows[0]?.pending||0)};
}

async function confirmManualFunding(tx:any,user:CurrentUser,r:any,payload:any){
 if(user.role!=="Finance"||r.status!=="Funding Verification Pending"||r.funding_type!=="Unconfirmed"||Number(r.creator_id)===user.id)throw new Error("Independent Finance funding verification is required.");
   const type=clean(payload.fundingType,30);
   if(!["Budget Only","Employee Advance"].includes(type))throw new Error("Select Budget Only or Employee Advance.");
   const reference=clean(payload.reference,160);
   const note=reason(payload.note);
   const released=type==="Employee Advance"?amount(payload.releasedAmount,"confirmed employee advance"):0;
   if(reference.length<5)throw new Error("Enter the original disbursement or verified funding exception reference.");
   if(type==="Employee Advance"&&(released<=0||reference.length<5))throw new Error("Finance must confirm the advance amount and enter the disbursement reference.");
   if(type==="Employee Advance"&&released<Number(r.actual_total))throw new Error("Confirmed advance is less than reported expenses. Resolve the shortfall before confirming.");
   const over=budgetVariance(Number(r.original_approved_amount),Number(r.actual_total))<0;
   if(over&&type==="Budget Only"&&(reference.length<5||note.length<8))throw new Error("For an authorized over-budget report without an employee advance, Finance must enter a verified settlement reference and explanation.");
   if(over&&!r.exception_approved_at)throw new Error("An over-budget report requires independent exception approval before Finance verification.");
   const cap=over?Number(r.actual_total):Number(r.original_approved_amount);
   if(type==="Employee Advance"&&released>cap+0.001)throw new Error("Confirmed advance exceeds the authorized amount.");
   const due=type==="Budget Only"?0:amount(Math.max(0,released-Number(r.actual_total)));
   const funds=await paid(tx,r);
   if(type==="Budget Only"&&(funds.pending>0||funds.verified>0))throw new Error("Resolve submitted refund evidence before closing a report with no employee advance.");
   if(funds.verified>due)throw new Error("Previously verified refunds exceed the confirmed advance balance; investigate the discrepancy.");
   const next=type==="Budget Only"?(budgetVariance(Number(r.original_approved_amount),Number(r.actual_total))>0?"Savings Recorded":"Completed"):refundState(due-funds.verified,funds.pending,funds.verified);
   await tx`UPDATE expense_reconciliations SET funding_type=${type},funding_reference=${reference||null},funding_note=${note||null},released_amount=${released},funding_verified_at=NOW(),finance_verified_by=${user.id},status=${next},completed_at=${CLOSED.includes(next)?new Date().toISOString():null},updated_at=NOW() WHERE id=${r.id}`;
   await event(tx,user,r,"Funding Verified",next,`${type}: ${released.toFixed(2)} confirmed; ${due.toFixed(2)} refund due. ${note}`);
   await notify(tx,"creator",r,next==="Refund Pending"?"Unused funds to return":"Expense reconciliation finalized",r.reconciliation_no+" — "+next+(due>0?` — NGN ${due.toFixed(2)} outstanding`:""));
   await notifyOversight(tx,r,"Expense funding confirmed",r.reconciliation_no+" — "+next+(due>0?` — NGN ${due.toFixed(2)} refund due`:""));
   return {id:Number(r.id),status:next,released,type};
}
export async function getExpenseReconciliationData(user:CurrentUser){
 if(![...EMPLOYEE_ROLES,...OBSERVER_ROLES].includes(user.role))throw new Error("Access denied.");
 const sql=db();
 const rows=await sql<any[]>`
 SELECT er.*,pr.request_no,pr.category request_category,pr.department_project,pr.justification,pr.assigned_procurement_manager_id,COALESCE((SELECT u.id FROM users u WHERE u.id=pr.assigned_procurement_manager_id AND u.role='Procurement Manager' AND u.is_active=TRUE),(SELECT MIN(u.id) FROM users u WHERE u.role='Procurement Manager' AND u.is_active=TRUE HAVING COUNT(*)=1)) effective_procurement_manager_id,
        cu.full_name creator_name,rv.full_name reviewer_name
 FROM expense_reconciliations er JOIN purchase_requests pr ON pr.id=er.request_id
 LEFT JOIN users cu ON cu.id=er.creator_id LEFT JOIN users rv ON rv.id=er.reviewer_id
 WHERE (${user.role==="Admin"||user.role==="Auditor"} OR (er.status<>'Deleted Draft' AND (
 ${user.role==="Finance"||user.role==="Approver"}
 OR er.creator_id=${user.id}
 OR (${user.role==="Procurement Manager"} AND COALESCE((SELECT u.id FROM users u WHERE u.id=pr.assigned_procurement_manager_id AND u.role='Procurement Manager' AND u.is_active=TRUE),(SELECT MIN(u.id) FROM users u WHERE u.role='Procurement Manager' AND u.is_active=TRUE HAVING COUNT(*)=1))=${user.id}))))
 ORDER BY er.updated_at DESC,er.id DESC LIMIT 300`;
 const ids=rows.map(r=>Number(r.id));
 const items=ids.length?await sql<any[]>`SELECT id,reconciliation_id,request_item_id,item_name,item_description,budget_quantity,budget_unit_price,budget_total,actual_quantity,actual_unit_price,actual_total,note,actual_entered FROM expense_reconciliation_items WHERE reconciliation_id IN ${sql(ids)} ORDER BY id`:[];
 const refunds=ids.length?await sql<any[]>`SELECT f.id,f.reconciliation_id,f.amount,f.transfer_reference,f.transfer_date,f.note,f.status,f.submitted_by,f.reviewed_by,f.review_note,f.submitted_at,f.reviewed_at,f.bank_credit_reference,f.bank_credit_date,u.full_name reviewer_name FROM expense_reconciliation_refunds f LEFT JOIN users u ON u.id=f.reviewed_by WHERE f.reconciliation_id IN ${sql(ids)} ORDER BY f.id DESC`:[];
 const evidence=ids.length?await sql<any[]>`SELECT id,reconciliation_id,refund_id,kind,file_name,mime_type,byte_length,uploaded_by,created_at FROM expense_reconciliation_evidence WHERE reconciliation_id IN ${sql(ids)} ORDER BY created_at DESC`:[];
 const events=ids.length?await sql<any[]>`SELECT ev.*,u.full_name actor_name,u.role actor_role FROM expense_reconciliation_events ev LEFT JOIN users u ON u.id=ev.actor_id WHERE ev.reconciliation_id IN ${sql(ids)} ORDER BY ev.created_at DESC,ev.id DESC`:[];
 const candidates=canCreate(user)?await sql<any[]>`
 SELECT pr.id,pr.request_no,pr.department_project,pr.category,pr.justification,pr.estimated_amount,pr.status
 FROM purchase_requests pr
 WHERE pr.requested_by=${user.id}
 AND (pr.approved_at IS NOT NULL OR pr.status IN ${sql(APPROVED_REQUEST)})
 AND pr.approval_rescinded_at IS NULL
 AND COALESCE(pr.status,'') NOT IN ('Draft','Rejected','Cancelled','Deleted Draft','Returned for Correction','Sent for Procurement Review','Submitted for Approval','Pending Approval','Pending Approver/MD Approval')
 AND NOT EXISTS(SELECT 1 FROM expense_reconciliations er WHERE er.request_id=pr.id AND er.status<>'Deleted Draft')
 AND EXISTS(SELECT 1 FROM purchase_request_items pi WHERE pi.request_id=pr.id)
 ORDER BY COALESCE(pr.approved_at,pr.updated_at,pr.created_at) DESC LIMIT 200`:[];
 return {records:rows.map(r=>({...r,id:Number(r.id),request_id:Number(r.request_id),creator_id:Number(r.creator_id),original_approved_amount:Number(r.original_approved_amount),actual_total:Number(r.actual_total),released_amount:Number(r.released_amount)})),
   items:items.map(r=>({...r,id:Number(r.id),reconciliation_id:Number(r.reconciliation_id),request_item_id:Number(r.request_item_id),budget_quantity:Number(r.budget_quantity),budget_unit_price:Number(r.budget_unit_price),budget_total:Number(r.budget_total),actual_quantity:Number(r.actual_quantity),actual_unit_price:Number(r.actual_unit_price),actual_total:Number(r.actual_total)})),
   refunds:refunds.map(r=>({...r,id:Number(r.id),reconciliation_id:Number(r.reconciliation_id),amount:Number(r.amount)})),
   evidence:evidence.map(r=>({...r,id:Number(r.id),reconciliation_id:Number(r.reconciliation_id)})),
   events:events.map(r=>({...r,id:Number(r.id),reconciliation_id:Number(r.reconciliation_id)})),
   candidates:candidates.map(r=>({...r,id:Number(r.id),estimated_amount:Number(r.estimated_amount)})),
   role:user.role,userId:user.id};
}

export async function getExpenseEvidence(user:CurrentUser,evidenceId:number){
 const sql=db();
 const rows=await sql<any[]>`SELECT ev.*,er.creator_id,er.status,pr.assigned_procurement_manager_id,COALESCE((SELECT u.id FROM users u WHERE u.id=pr.assigned_procurement_manager_id AND u.role='Procurement Manager' AND u.is_active=TRUE),(SELECT MIN(u.id) FROM users u WHERE u.role='Procurement Manager' AND u.is_active=TRUE HAVING COUNT(*)=1)) effective_procurement_manager_id FROM expense_reconciliation_evidence ev JOIN expense_reconciliations er ON er.id=ev.reconciliation_id JOIN purchase_requests pr ON pr.id=er.request_id WHERE ev.id=${evidenceId}`;
 const item=rows[0];if(!item||!accessible(user,item))throw new Error("Evidence not found or access denied.");
 return item;
}

export async function runExpenseReconciliationAction(user:CurrentUser,action:string,payload:any){
 if(![...EMPLOYEE_ROLES,...OBSERVER_ROLES].includes(user.role))throw new Error("This role is not authorized.");
 const sql=db();
 const recordId=action==="create"?0:id(payload.reconciliationId);
 return sql.begin(async tx=>{
  if(action==="create"){
   if(!canCreate(user))throw new Error("Only a request originator can create a reconciliation.");
   const requestId=id(payload.requestId);
   const prs=await tx<any[]>`SELECT * FROM purchase_requests WHERE id=${requestId} FOR UPDATE`;
   const pr=prs[0];if(!pr||Number(pr.requested_by)!==user.id)throw new Error("Choose a purchase request that you created.");
   if(pr.approval_rescinded_at||!(pr.approved_at||APPROVED_REQUEST.includes(String(pr.status||"")))||["Rejected","Cancelled","Deleted Draft","Draft","Returned for Correction","Sent for Procurement Review","Submitted for Approval","Pending Approval","Pending Approver/MD Approval"].includes(String(pr.status||"")))throw new Error("Only currently approved purchase requests can be reconciled.");
   const existing=await tx<any[]>`SELECT id FROM expense_reconciliations WHERE request_id=${requestId} AND status<>'Deleted Draft'`;
   if(existing.length)throw new Error("This request already has an expense reconciliation. Open the existing draft or record.");
   const src=await tx<any[]>`SELECT * FROM purchase_request_items WHERE request_id=${requestId} ORDER BY id`;
   if(!src.length)throw new Error("This request has no item lines to reconcile.");
   const no="ER-"+new Date().toISOString().replace(/[-:.TZ]/g,"").slice(0,14)+"-"+randomUUID().slice(0,6).toUpperCase();
   const reviewer=reviewerRole(user);
   const rows=await tx<any[]>`INSERT INTO expense_reconciliations(reconciliation_no,request_id,creator_id,reviewer_role,original_approved_amount,original_status,explanation,status) VALUES (${no},${requestId},${user.id},${reviewer},${amount(pr.estimated_amount)},${pr.status||""},'','Draft') RETURNING *`;
   const r=rows[0];
   for(const item of src){await tx`INSERT INTO expense_reconciliation_items(reconciliation_id,request_item_id,item_name,item_description,budget_quantity,budget_unit_price,budget_total) VALUES (${r.id},${item.id},${item.item_name},${item.description},${item.quantity||0},${item.unit_price||0},${item.total||0})`;}
   await event(tx,user,r,"Reconciliation Draft Created","Draft",`Linked to ${pr.request_no}`);
   return {id:Number(r.id)};
  }
  const r=await getRow(tx,recordId);
  if(!accessible(user,r))throw new Error("Access denied to this reconciliation.");
  if(action==="withdraw"){
   if(!canWithdrawExpense(r,user.id,user.role))throw new Error("Only your own submitted report awaiting its first independent review can be withdrawn. Refresh to check its current status.");
   if(!sameSubmission(r.submitted_at,payload.submittedAt))throw new Error("This submission has changed. Refresh the report before withdrawing.");
   const note=reason(payload.reason);
   // The report is already locked FOR UPDATE. Keep the original submission timestamp so this historical draft cannot be deleted.
   await tx`UPDATE expense_reconciliations SET status='Draft',updated_at=NOW() WHERE id=${r.id}`;
   await event(tx,user,r,"Submission Withdrawn","Draft",note);
   // Retire only the obsolete review reminder, not unrelated notices or historical events.
   await tx`UPDATE notifications SET is_read=TRUE,popup_shown=TRUE WHERE entity_type='Expense Reconciliation' AND entity_id=${r.id} AND title='Expense reconciliation to review' AND is_read=FALSE`;
   if(r.reviewer_role==="Approver"||r.effective_procurement_manager_id)await notify(tx,r.reviewer_role==="Approver"?"approver":"procurement",r,"Expense reconciliation withdrawn",r.reconciliation_no+" was withdrawn by its originator for correction. It is no longer awaiting review.");
   return {id:Number(r.id),status:"Draft"};
  }
  if(action==="delete-draft"){
   if(Number(r.creator_id)!==user.id||r.status!=="Draft"||r.submitted_at)throw new Error("Only your never-submitted draft may be deleted.");
   await tx`UPDATE expense_reconciliations SET status='Deleted Draft',updated_at=NOW() WHERE id=${r.id}`;
   await event(tx,user,r,"Draft Deleted","Deleted Draft","Unsubmitted draft archived; original purchase request preserved.");
   return {id:Number(r.id),status:"Deleted Draft"};
  }
  if(action==="save"||action==="submit"){
   if(Number(r.creator_id)!==user.id||!EDITABLE.includes(r.status))throw new Error("Only your draft or returned reconciliation can be edited.");
   const rows=await tx<any[]>`SELECT * FROM expense_reconciliation_items WHERE reconciliation_id=${r.id} ORDER BY id`;
   const input=Array.isArray(payload.items)?payload.items:[];
   if(input.length!==rows.length)throw new Error("All original request items must be included.");
   const requested=new Map<number,any>(input.map((x:any)=>[Number(x.id),x]));
   let total=0;
   for(const item of rows){
    const changed=requested.get(Number(item.id));if(!changed)throw new Error("An original request item is missing.");
    if(changed.actualQuantity===null||changed.actualQuantity===undefined||changed.actualQuantity===""||changed.actualUnitPrice===null||changed.actualUnitPrice===undefined||changed.actualUnitPrice==="")throw new Error("Enter a quantity and unit price; use explicit zero for an unpurchased item.");
    if(typeof changed.entered!=="boolean")throw new Error("Confirm the actual quantities and prices for each item.");
    const qty=quantity(changed.actualQuantity);
    const price=amount(changed.actualUnitPrice,"unit price");
    const line=amount(Math.round(qty*price*100)/100,"line total");
    total+=line;
    await tx`UPDATE expense_reconciliation_items SET actual_quantity=${qty},actual_unit_price=${price},actual_total=${line},note=${clean(changed.note,500)||null},actual_entered=${changed.entered} WHERE id=${item.id}`;
   }
   total=amount(total,"total");
   await tx`UPDATE expense_reconciliations SET actual_total=${total},explanation=${clean(payload.explanation,1500)},updated_at=NOW() WHERE id=${r.id}`;
   await event(tx,user,r,"Draft Updated",r.status,"Actual expenses updated: NGN "+total.toFixed(2));
   if(action==="save")return {id:Number(r.id),total};
   r.actual_total=total;r.explanation=clean(payload.explanation,1500);
  }
  if(action==="upload"){
   if(Number(r.creator_id)!==user.id||!EDITABLE.includes(r.status))throw new Error("Receipts can be uploaded while the reconciliation is being drafted or corrected.");
   const f=uploadFile(payload.file);
   await tx`INSERT INTO expense_reconciliation_evidence(reconciliation_id,kind,file_name,mime_type,byte_length,file_checksum,content,uploaded_by) VALUES (${r.id},'Expense Receipt',${f.fileName},${f.mimeType},${f.bytes},${f.checksum},decode(${f.base64},'base64'),${user.id})`;
   await event(tx,user,r,"Expense Receipt Uploaded",r.status,f.fileName);
   return {id:Number(r.id)};
  }
  if(action==="submit"){
   if(Number(r.creator_id)!==user.id||!EDITABLE.includes(r.status))throw new Error("Only your draft or returned reconciliation can be submitted.");
   const originals=await tx<any[]>`SELECT status,approval_rescinded_at FROM purchase_requests WHERE id=${r.request_id}`;
   if(!originals[0]||originals[0].approval_rescinded_at||["Rejected","Cancelled","Deleted Draft","Draft","Returned for Correction","Sent for Procurement Review","Submitted for Approval","Pending Approval","Pending Approver/MD Approval"].includes(String(originals[0].status||"")))throw new Error("The linked request no longer has a valid approval and cannot be reconciled.");
   const actual=await totals(tx,r);
   const savedLines=await tx<any[]>`SELECT * FROM expense_reconciliation_items WHERE reconciliation_id=${r.id}`;
   validateExpenseLines(savedLines,Number(r.original_approved_amount),actual,r.explanation);
   const initialReviewer=user.role==="Procurement Manager"?"Approver":"Procurement Manager";
   const receipts=await tx<any[]>`SELECT COUNT(*)::int count FROM expense_reconciliation_evidence WHERE reconciliation_id=${r.id} AND kind='Expense Receipt'`;
   if(actual>0&&Number(receipts[0].count)===0)throw new Error("Upload at least one actual purchase receipt before submitting.");
   const next="Submitted";
   await tx`UPDATE expense_reconciliations SET status=${next},reviewer_role=${initialReviewer},reviewer_id=NULL,reviewed_at=NULL,exception_approved_by=NULL,exception_approved_at=NULL,actual_total=${actual},submitted_at=NOW(),updated_at=NOW() WHERE id=${r.id}`;
   await event(tx,user,r,"Submitted for Independent Review",next,"Expense report submitted.");
   await notify(tx,initialReviewer==="Approver"?"approver":"procurement",r,"Expense reconciliation to review",r.reconciliation_no+" is awaiting review.");
   return {id:Number(r.id),status:next};
  }
  if(action==="review"){
   if(!["Submitted"].includes(r.status))throw new Error("This report is no longer awaiting review.");
   if(!sameSubmission(r.submitted_at,payload.submittedAt))throw new Error("This submission has changed. Refresh and inspect the current report before reviewing.");
   if(payload.reviewerRole!==r.reviewer_role)throw new Error("The review stage has changed. Refresh before reviewing.");
   if(r.reviewer_role!==user.role||Number(r.creator_id)===user.id)throw new Error("This reconciliation requires an independent "+r.reviewer_role+" reviewer.");
   if(user.role==="Procurement Manager"&&Number(r.effective_procurement_manager_id)!==user.id)throw new Error("This reconciliation is assigned to a different Procurement Manager.");
   const decision=clean(payload.decision,20);
   if(!["approve","return","reject"].includes(decision))throw new Error("Choose Approve, Return for Correction or Reject.");
   const note=decision==="approve"?clean(payload.note,1200):reason(payload.note);
   let next=decision==="approve"?"Funding Verification Pending":decision==="return"?"Returned for Correction":"Rejected";
   if(decision==="approve"){
    const reviewLines=await tx<any[]>`SELECT * FROM expense_reconciliation_items WHERE reconciliation_id=${r.id}`;
    validateExpenseLines(reviewLines,Number(r.original_approved_amount),Number(r.actual_total),r.explanation);
    const receipt=await tx<any[]>`SELECT COUNT(*)::int n FROM expense_reconciliation_evidence WHERE reconciliation_id=${r.id} AND kind='Expense Receipt'`;
    if(Number(r.actual_total)>0&&Number(receipt[0].n)===0)throw new Error("Purchase receipts are required for expenditure approval.");
   }
   const over=budgetVariance(Number(r.original_approved_amount),Number(r.actual_total))<0;
   if(decision==="approve"&&over&&user.role==="Procurement Manager"){
    await tx`UPDATE expense_reconciliations SET reviewer_role='Approver',reviewer_id=${user.id},reviewed_at=NOW(),procurement_note=${note||null},updated_at=NOW() WHERE id=${r.id}`;
    await event(tx,user,r,"Over-budget Expenses Verified; Exception Requested","Submitted",note||"Forwarded for independent exception authorization.");
    await notify(tx,"approver",r,"Over-budget expense exception awaiting approval",r.reconciliation_no);
    await notify(tx,"creator",r,"Over-budget report forwarded",r.reconciliation_no);
    return {id:Number(r.id),status:"Submitted"};
   }
   if(decision==="approve"&&over&&user.role==="Approver"){
    const exceptionNote=reason(payload.note);
    await tx`UPDATE expense_reconciliations SET exception_approved_by=${user.id},exception_approved_at=NOW() WHERE id=${r.id}`;
    await event(tx,user,r,"Over-budget Exception Authorized","Submitted",exceptionNote);
   }
   await tx`UPDATE expense_reconciliations SET status=${next},reviewer_id=${user.id},reviewed_at=NOW(),procurement_note=${note||null},rejection_reason=${decision==="reject"?note:null},updated_at=NOW() WHERE id=${r.id}`;
   await event(tx,user,r,decision==="approve"?"Expenses Verified":decision==="return"?"Returned for Correction":"Reconciliation Rejected",next,note);
   await tx`UPDATE notifications SET is_read=TRUE,popup_shown=TRUE WHERE entity_type='Expense Reconciliation' AND entity_id=${r.id} AND title IN ('Expense reconciliation to review','Over-budget expense exception awaiting approval') AND is_read=FALSE`;
   if(decision==="approve"){
    const linked=await applyRecordedFunding(tx,user,{...r,status:next});
    if(linked)return linked;
    await notify(tx,"creator",r,"Expense reconciliation verified",r.reconciliation_no+" — payment record missing or insufficient; Finance funding exception required.");
   }
   await notify(tx,decision==="approve"?"finance":"creator",r,decision==="approve"?"Expense report awaiting Finance verification":decision==="return"?"Expense reconciliation requires correction":"Expense reconciliation rejected",r.reconciliation_no+" — "+(note||next));
   return {id:Number(r.id),status:next};
  }
  if(action==="link-funding"){
   if(r.status!=="Funding Verification Pending"||!(user.role==="Finance"||user.role==="Admin"||user.role==="Procurement Manager"&&Number(r.effective_procurement_manager_id)===user.id||user.role==="Approver"&&r.reviewer_role==="Approver"))throw new Error("Only the assigned reviewer or Finance may link a pending funding record.");
   const result=await applyRecordedFunding(tx,user,r);
   if(!result)throw new Error("No unambiguous verified payment is available. Finance must resolve the funding exception.");
   return result;
  }
  if(action==="funding"){
   if(user.role!=="Finance"||r.status!=="Funding Verification Pending")throw new Error("Finance must verify funding after Procurement approval.");
   const linked=await applyRecordedFunding(tx,user,r);if(linked)return linked;
   return confirmManualFunding(tx,user,r,payload);
  }
  if(action==="refund"){
   const provisional=r.status==="Funding Verification Pending"&&r.funding_type==="Unconfirmed";
   const confirmed=["Refund Pending","Partially Refunded","Refund Submitted"].includes(r.status)&&r.funding_type==="Employee Advance"&&Boolean(r.funding_verified_at);
   if(Number(r.creator_id)!==user.id||(!provisional&&!confirmed))throw new Error("Refund evidence may only be submitted by the originator after independent expense verification.");
   const funds=await paid(tx,r);
   const due=refundBalances(provisional?Number(r.original_approved_amount):Number(r.released_amount),Number(r.actual_total),funds.verified,funds.pending).available;
   const value=amount(payload.amount,"refund amount");
   if(value<=0||value>due+0.001)throw new Error("Refund amount must be greater than zero and must not exceed the unreported balance.");
   const reference=normalizeRefundReference(payload.reference);
   const date=clean(payload.date,12);
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date>lagosToday())throw new Error("Choose a valid refund date that is not in the future.");
   // Serialize references across reports, in addition to the database unique indexes.
   await tx`SELECT pg_advisory_xact_lock(hashtext('procureflow:refund-references'))`;
   await assertUnusedRefundReference(tx,reference);
   const f=uploadFile(payload.file);
   const rows=await tx<any[]>`INSERT INTO expense_reconciliation_refunds(reconciliation_id,amount,transfer_reference,transfer_date,note,submitted_by) VALUES (${r.id},${value},${reference},${date},${clean(payload.note,600)||null},${user.id}) RETURNING id`;
   await tx`INSERT INTO expense_reconciliation_evidence(reconciliation_id,refund_id,kind,file_name,mime_type,byte_length,file_checksum,content,uploaded_by) VALUES (${r.id},${rows[0].id},'Refund Proof',${f.fileName},${f.mimeType},${f.bytes},${f.checksum},decode(${f.base64},'base64'),${user.id})`;
   const next=provisional?"Funding Verification Pending":"Refund Submitted";
   await tx`UPDATE expense_reconciliations SET status=${next},updated_at=NOW() WHERE id=${r.id}`;
   await event(tx,user,r,"Refund Evidence Submitted",next,`NGN ${value.toFixed(2)}; ref ${reference}`+(provisional?"; original funding unresolved; evidence only":""));
   await notify(tx,"finance",r,"Refund requires bank confirmation",r.reconciliation_no+` — NGN ${value.toFixed(2)}; ref ${reference}. Verify incoming funds in the company bank account.`);
   await notifyOversight(tx,r,"Employee refund submitted",r.reconciliation_no+` — NGN ${value.toFixed(2)} awaiting Finance bank confirmation.`);
   return {id:Number(r.id),refundId:Number(rows[0].id),status:next};
  }
  if(action==="verify-refund"){
   if(user.role!=="Finance"||!["Refund Submitted","Partially Refunded","Refund Pending","Funding Verification Pending"].includes(r.status))throw new Error("Only Finance can verify a pending refund.");
   const refundId=id(payload.refundId);
   const rows=await tx<any[]>`SELECT * FROM expense_reconciliation_refunds WHERE id=${refundId} AND reconciliation_id=${r.id} FOR UPDATE`;
   const refund=rows[0];if(!refund||refund.status!=="Submitted")throw new Error("This refund is no longer awaiting verification.");
   const decision=clean(payload.decision,20);
   if(!["verify","reject"].includes(decision))throw new Error("Select Verify or Reject.");
   const note=reason(payload.note);
   if(Number(r.creator_id)===user.id||Number(refund.submitted_by)===user.id)throw new Error("Independent Finance verification is required.");
   const provisional=r.status==="Funding Verification Pending"&&r.funding_type==="Unconfirmed";
   if(!provisional&&(r.funding_type!=="Employee Advance"||!r.funding_verified_at))throw new Error("Independent Finance verification of an employee advance is required.");
   let confirmedReleased=Number(r.released_amount);
   let bankRef:string|null=null,bankDate:string|null=null;
   if(decision==="verify"){
    const credit=validateBankCredit(amount(payload.bankAmount,"bank credit amount"),Number(refund.amount),payload.bankReference,payload.bankDate,lagosToday());
    bankRef=credit.ref;bankDate=credit.day;
    await tx`SELECT pg_advisory_xact_lock(hashtext('procureflow:refund-references'))`;
    await assertUnusedRefundReference(tx,bankRef,refundId);
    const proof=await tx<any[]>`SELECT id FROM expense_reconciliation_evidence WHERE refund_id=${refundId} AND reconciliation_id=${r.id} AND kind='Refund Proof' LIMIT 1`;
    if(!proof.length)throw new Error("Refund proof is missing. Return the submission for correction.");
    if(provisional){
     const source=await recordedFunding(tx,r);
     if(source&&source.type!=="Employee Advance")throw new Error("The ledger indicates direct payment, not an employee advance. Resolve the discrepancy before allocating this refund.");
     if(source){confirmedReleased=source.released;}
     else{if(payload.fundingType!=="Employee Advance")throw new Error("Confirm the original employee advance alongside this bank receipt.");confirmedReleased=amount(payload.releasedAmount,"confirmed employee advance");}
     const funds=await paid(tx,r);
     if(Number(refund.amount)>refundBalances(confirmedReleased,Number(r.actual_total),funds.verified,0).outstanding)throw new Error("This receipt exceeds the confirmed refund balance. Resolve the funding discrepancy before verification.");
     const linked=source?await applyRecordedFunding(tx,user,r):await confirmManualFunding(tx,user,r,{fundingType:payload.fundingType,releasedAmount:payload.releasedAmount,reference:payload.fundingReference,note:payload.fundingNote});
     if(!linked||linked.type!=="Employee Advance")throw new Error("Employee advance could not be established.");
     confirmedReleased=linked.released;
    }
    const funds=await paid(tx,r);
    if(Number(refund.amount)>refundBalances(confirmedReleased,Number(r.actual_total),funds.verified,0).outstanding)throw new Error("This receipt exceeds the confirmed outstanding balance. Resolve the discrepancy before verification.");
   }
   await tx`UPDATE expense_reconciliation_refunds SET status=${decision==="verify"?"Verified":"Rejected"},reviewed_by=${user.id},review_note=${note},reviewed_at=NOW(),bank_credit_reference=${bankRef},bank_credit_date=${bankDate} WHERE id=${refundId}`;
   const sums=await paid(tx,r);
   const unresolved=provisional&&decision==="reject";
   const remaining=unresolved?null:refundBalances(confirmedReleased,Number(r.actual_total),sums.verified,sums.pending).outstanding;
   const next=remaining===null?"Funding Verification Pending":refundState(remaining,sums.pending,sums.verified);
   await tx`UPDATE expense_reconciliations SET status=${next},completed_at=${next==="Completed"?new Date().toISOString():null},updated_at=NOW() WHERE id=${r.id}`;
   const resultNote=`NGN ${Number(refund.amount).toFixed(2)}; employee ref ${refund.transfer_reference}; ${decision==="verify"?`bank credit ref ${bankRef}, date ${bankDate}; `:""}${remaining===null?"Funding remains unresolved":"outstanding NGN "+remaining.toFixed(2)}. ${note}`;
   await event(tx,user,r,decision==="verify"?"Refund Verified by Finance":"Refund Evidence Rejected",next,resultNote);
   const statusMessage=r.reconciliation_no+` — ${decision==="verify"?"Bank receipt confirmed":"Refund evidence rejected"}; ${remaining===null?"funding remains unresolved":"outstanding NGN "+remaining.toFixed(2)}. ${next}.`;
   await notify(tx,"creator",r,decision==="verify"?"Refund confirmed by Finance":"Refund evidence rejected",statusMessage);
   await notifyOversight(tx,r,decision==="verify"?"Employee refund verified by Finance":"Employee refund evidence rejected",statusMessage);
   return {id:Number(r.id),status:next,remaining};
  }
  throw new Error("Unsupported expense reconciliation action.");
 });
}
