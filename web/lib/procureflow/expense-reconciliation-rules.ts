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
