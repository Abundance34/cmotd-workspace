// Apply after historical build overlays, which reconstruct the production shell.
import fs from "node:fs";
import path from "node:path";
const root = process.cwd();
function patch(file, transform) {
  const p = path.join(root, file), before = fs.readFileSync(p, "utf8"), after = transform(before);
  if (before !== after) fs.writeFileSync(p, after);
}
function replace(source, anchor, value) {
  if (!source.includes(anchor)) throw new Error("Assistant integration anchor missing; refusing an incomplete build.");
  return source.replace(anchor, value);
}
patch("app/app/page.tsx", s => {
  if (s.includes("// PERSONAL_AI_ASSISTANT_PAGE")) return s;
  s = 'import { settings as assistantSettings } from "@/lib/assistant/contracts";\n// PERSONAL_AI_ASSISTANT_PAGE\n' + s;
  return replace(s, "<CompleteRoleShell", '<CompleteRoleShell\n      assistantAvailable={assistantSettings().enabled && user.role === "Admin" && user.id === assistantSettings().ownerId}');
});
patch("components/complete-role-shell.tsx", s => {
  if (s.includes("// PERSONAL_AI_ASSISTANT_SHELL")) return s;
  s = replace(s, '"use client";', '"use client";\n// PERSONAL_AI_ASSISTANT_SHELL\nimport { AIAssistant } from "@/components/ai-assistant";');
  s = replace(s, "type Props = {", "type Props = {\n  assistantAvailable?: boolean;");
  s = replace(s, "const nav=ROLE_SECTIONS[user.role];", 'const baseNav=ROLE_SECTIONS[user.role];const nav={...baseNav,sections:props.assistantAvailable&&user.role==="Admin"?[...baseNav.sections,"AI Assistant"]:baseNav.sections};');
  s = replace(s, "<AdminGroupedNavigation section=", "<AdminGroupedNavigation assistantAvailable={props.assistantAvailable} section=");
  return replace(s, 'if(section==="Income"', 'if(section==="AI Assistant" && props.assistantAvailable && user.role==="Admin")content=<AIAssistant/>;\n    else if(section==="Income"');
});
patch("components/admin-control-centre-v2.tsx", s => {
  if (s.includes("// PERSONAL_AI_ASSISTANT_NAV")) return s;
  s = replace(s, "export function AdminGroupedNavigation({ section, onSelect }: { section: string; onSelect: (section: string) => void }) {", "// PERSONAL_AI_ASSISTANT_NAV\nexport function AdminGroupedNavigation({ section, onSelect, assistantAvailable }: { section: string; onSelect: (section: string) => void; assistantAvailable?: boolean }) {\n  const groups = ADMIN_GROUPS.map(g => g.name === 'Overview' && assistantAvailable ? {...g, sections: [...g.sections, 'AI Assistant']} : g);");
  return replace(s, "{ADMIN_GROUPS.map((group)", "{groups.map((group)");
});
console.log("Personal AI Assistant shell integration ready.");
