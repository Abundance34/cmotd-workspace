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
