import { createHash } from "node:crypto";
import { AssistantError, type Query, type Settings, type Identity } from "./contracts";

export function sessionHash(token: string) { return createHash("sha256").update(token).digest("hex"); }
export function scope(identity: Identity) {
  return createHash("sha256").update(`${identity.workspace}:${identity.userId}:${identity.sessionHash}`).digest("hex");
}
export async function authorize(tx: Query, tokenHash: string, config: Settings): Promise<Identity> {
  if (!config.enabled) throw new AssistantError("The assistant is switched off.", 404);
  if (!Number.isSafeInteger(config.ownerId) || config.ownerId < 1 || !/^[\w-]{1,64}$/.test(config.workspace)) throw new AssistantError("Assistant account setup is incomplete.");
  if (!tokenHash) throw new AssistantError("Please sign in to use the assistant.", 401);
  const [u] = await tx.query(`SELECT u.id,u.username,u.role FROM user_sessions s JOIN users u ON u.id=s.user_id
    WHERE s.session_token=$1 AND s.status='Active' AND s.logout_at IS NULL AND s.expires_at>NOW()
    AND u.is_active=TRUE AND COALESCE(u.account_locked,FALSE)=FALSE AND COALESCE(u.must_change_password,FALSE)=FALSE
    AND u.id=$2 AND u.role='Admin'
    AND EXISTS(SELECT 1 FROM role_permissions WHERE role_name=u.role AND permission_name='admin') LIMIT 1`, [tokenHash, config.ownerId]);
  if (!u) throw new AssistantError("This assistant is restricted to its configured Admin account. Please check your session.", 403);
  const tenants = await tx.query(`SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema()
    AND table_name IN ('users','purchase_requests','payments','purchase_orders','receipt_records','vendors','workflow_events','approval_history')
    AND column_name IN ('company_id','tenant_id','organization_id','organisation_id') LIMIT 1`);
  if (tenants.length) throw new AssistantError("Company-scoped data needs an access adapter before the assistant can be used.");
  return { userId: Number(u.id), username: u.username, sessionHash: tokenHash, workspace: config.workspace };
}
