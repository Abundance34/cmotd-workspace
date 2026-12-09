export function budgetVariance(budget:number,actual:number){return (Math.round(budget*100)-Math.round(actual*100))/100;}
type ExpenseLine={actual_entered:boolean;actual_quantity:number|string;actual_unit_price:number|string;budget_quantity:number|string;budget_unit_price:number|string;note?:string|null;item_name?:string;actual_total:number|string};
export function validateExpenseLines(lines:ExpenseLine[],budget:number,actual:number,explanation:unknown){
 if(!lines.length||lines.some(line=>line.actual_entered!==true))throw new Error("Confirm actual quantities and prices for every item, including items not purchased.");
 const computed=lines.reduce((sum,line)=>sum+Math.round(Number(line.actual_total)*100),0);
 if(computed!==Math.round(actual*100))throw new Error("Actual expenditure does not match the saved item totals.");
 for(const line of lines){
  if((Number(line.actual_quantity)!==Number(line.budget_quantity)||Number(line.actual_unit_price)!==Number(line.budget_unit_price))&&String(line.note||"").trim().length<8)throw new Error("Explain the quantity or price difference for "+(line.item_name||"each changed item")+".");
 }
 if((budgetVariance(budget,actual)!==0||actual===0)&&String(explanation||"").trim().length<8)throw new Error("Provide a clear explanation of the budget difference or why no expenditure occurred (at least 8 characters).");
}

type WithdrawalRecord={
 creator_id:number|string; status:string; reviewer_role:string; submitted_at?:unknown;
 reviewed_at?:unknown; reviewer_id?:unknown; exception_approved_at?:unknown; exception_approved_by?:unknown;
 funding_verified_at?:unknown; finance_verified_by?:unknown; funding_type?:string;
};
function timestamp(value:unknown){return value instanceof Date?value.getTime():typeof value==="string"?Date.parse(value):NaN;}
export function sameSubmission(current:unknown,expected:unknown){
 const a=timestamp(current),b=timestamp(expected);return Number.isFinite(a)&&Number.isFinite(b)&&a===b;
}
export function canWithdrawExpense(record:WithdrawalRecord|null|undefined,userId:number,role:string){
 if(!record||!Number.isSafeInteger(userId)||userId<=0||Number(record.creator_id)!==userId)return false;
 if(!["Facility Manager","ICT","Logistics Officer","Procurement Manager"].includes(role))return false;
 if(record.status!=="Submitted"||record.reviewer_role!==(role==="Procurement Manager"?"Approver":"Procurement Manager"))return false;
 const submitted=timestamp(record.submitted_at);
 if(!Number.isFinite(submitted)||record.exception_approved_at||record.exception_approved_by||record.funding_verified_at||record.finance_verified_by||record.funding_type!=="Unconfirmed")return false;
 // Prior returned-for-correction decisions may predate this submission; current review decisions block withdrawal.
 if(record.reviewed_at){const reviewed=timestamp(record.reviewed_at);if(!Number.isFinite(reviewed)||reviewed>=submitted)return false;}
 else if(record.reviewer_id)return false;
 return true;
}

export function refundBalances(released:number,spent:number,verified:number,pending:number){
 const cents=(n:number)=>Math.round(n*100);
 const expected=Math.max(0,cents(released)-cents(spent));
 const outstanding=Math.max(0,expected-cents(verified));
 return {expected:expected/100,verified:cents(verified)/100,pending:cents(pending)/100,outstanding:outstanding/100,available:Math.max(0,outstanding-cents(pending))/100};
}
export function refundState(outstanding:number,pending:number,verified:number){
 return outstanding===0&&pending===0?"Completed":pending>0?"Refund Submitted":verified>0?"Partially Refunded":"Refund Pending";
}
export function normalizeRefundReference(value:unknown){
 const s=String(value??"").trim().replace(/\s+/g,"").toUpperCase();
 if(s.length<5||s.length>160||!/[A-Z0-9]/.test(s))throw new Error("Enter a valid bank transaction reference (5–160 characters).");
 return s;
}
export function validateBankCredit(amount:number,expected:number,reference:unknown,date:unknown,today:string){
 if(!Number.isFinite(amount)||amount<=0||Math.round(amount*100)!==Math.round(expected*100)||Math.abs(amount*100-Math.round(amount*100))>0.00001)throw new Error("The verified bank credit must exactly match this refund amount.");
 const ref=normalizeRefundReference(reference);
 const day=String(date??"");
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||day>today)throw new Error("Enter a valid bank credit date that is not in the future.");
 return {ref,day};
}

type FundingPayment={id:unknown;amount:unknown;currency:unknown;status:unknown;verification_status:unknown;paid_by:unknown;paid_by_role:unknown;payment_date:unknown;payment_reference:unknown;payment_method:unknown;payee_type:unknown;payee_verified:unknown;payee_request_id:unknown;request_id:unknown;vendor_id:unknown;payee_vendor_id:unknown;funding_classification:unknown;funding_employee_id:unknown;funding_attested_at:unknown};
export function resolveRecordedFunding(payments:FundingPayment[],requestId:number,employeeId:number,budget:number,spent:number){
 if(payments.length!==1||budgetVariance(budget,spent)<0)return null;
 const p=payments[0],paid=Number(p.amount),reference=String(p.payment_reference||"").trim();
 if(p.status!=="Paid"||p.verification_status!=="Verified"||!["Finance","Admin"].includes(String(p.paid_by_role))||!Number(p.paid_by)||!p.payment_date||reference.length<5||p.currency!=="NGN"||!Number.isFinite(paid)||paid<=0||Number(p.request_id)!==requestId||Number(p.payee_request_id)!==requestId||p.payee_verified!=="Finance Verified"||paid>budget||paid<spent)return null;
 const explicit=Boolean(p.funding_attested_at);
 const employee=explicit&&p.funding_classification==="Employee Advance"&&Number(p.funding_employee_id)===employeeId&&p.payee_type==="Individual"&&!p.vendor_id&&!p.payee_vendor_id;
 const direct=explicit&&p.funding_classification==="Direct Payment"&&!p.funding_employee_id;
 const legacyVendor=!p.funding_classification&&p.payment_method==="Bank Transfer"&&p.payee_type==="Vendor"&&Number(p.vendor_id)>0&&Number(p.vendor_id)===Number(p.payee_vendor_id)&&!reference.startsWith("PF-PAID-");
 if(!employee&&!direct&&!legacyVendor)return null;
 // Vendor disbursements must match reported expenditure: a supplier overpayment is not employee savings.
 if(!employee&&Math.round(paid*100)!==Math.round(spent*100))return null;
 const released=employee?paid:0;
 return {paymentId:Number(p.id),paidBy:Number(p.paid_by),reference,type:employee?"Employee Advance":"Budget Only",released,due:employee?refundBalances(paid,spent,0,0).expected:0,status:employee?(paid>spent?"Refund Pending":"Completed"):(budget>spent?"Savings Recorded":"Completed")};
}
