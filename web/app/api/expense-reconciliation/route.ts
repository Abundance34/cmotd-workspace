import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getExpenseReconciliationData,runExpenseReconciliationAction } from "@/lib/procureflow/expense-reconciliation";
import { verifyActiveAuditSigningKey } from "@/lib/procureflow/security-check";
export const runtime="nodejs";
export async function GET(){
 const user=await getCurrentUser();if(!user)return NextResponse.json({error:"Authentication required."},{status:401});
 try{return NextResponse.json(await getExpenseReconciliationData(user),{headers:{"Cache-Control":"no-store"}});}
 catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Unable to load reconciliations."},{status:500});}
}
export async function POST(request:Request){
 const user=await getCurrentUser();if(!user)return NextResponse.json({error:"Authentication required."},{status:401});
 const valid=await verifyActiveAuditSigningKey().catch(()=>false);
 if(!valid)return NextResponse.json({error:"Writes are locked until the audit signing key is healthy."},{status:503});
 let action="unknown";
 try{
  const body=await request.json();
  if(!body||typeof body!=="object")throw new Error("Invalid request.");
  action=String(body.action||"");
  const result=await runExpenseReconciliationAction(user,action,body.payload||{});
  return NextResponse.json({ok:true,result},{headers:{"Cache-Control":"no-store"}});
 }catch(e){
  const message=e instanceof Error?e.message:"Action failed.";
  const code=typeof (e as any)?.code==="string"?(e as any).code:null;
  // Do not log request bodies, receipts, connection strings, or employee financial details.
  console.warn("expense-reconciliation action failed",{action:["review","funding","refund","verify-refund","link-funding","create","save","submit","withdraw","delete-draft","upload"].includes(action)?action:"unknown",role:user.role,code,category:code?"database":/submission has changed|review stage has changed/i.test(message)?"stale-review":/access denied|not authorized|independent|different Procurement Manager/i.test(message)?"permission":"validation"});
  const safeMessage=code==="23505"?"A matching transaction or record already exists. Refresh before retrying.":code?"The database could not complete this action. No changes were saved. Contact the administrator if it persists.":message;
  return NextResponse.json({error:safeMessage},{status:code==="23505"?409:code?500:/access denied|not authorized|Only Finance|independent|different Procurement Manager/i.test(message)?403:400});
 }
}
