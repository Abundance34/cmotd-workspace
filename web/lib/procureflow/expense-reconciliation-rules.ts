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
