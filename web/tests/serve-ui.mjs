// Isolated browser fixture. No database or model requests; not a Next.js route.
import { build } from "esbuild";
import { createServer } from "node:http";
const output = await build({ entryPoints: ["tests/ui-fixture.tsx"], bundle: true, write: false, outdir: "test-output", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } });
const js = output.outputFiles.find(f => f.path.endsWith(".js")).text;
const css = output.outputFiles.find(f => f.path.endsWith(".css")).text;
createServer((req, res) => {
  if (req.url === "/app.js") { res.setHeader("Content-Type", "text/javascript"); res.end(js); }
  else if (req.url === "/app.css") { res.setHeader("Content-Type", "text/css"); res.end(css); }
  else res.end('<!doctype html><html><head><title>Assistant test</title><link rel="stylesheet" href="/app.css"><style>body{font-family:system-ui;padding:24px;color:#1b2b44;background:#f7f9fc}button{cursor:pointer;padding:10px;border:1px solid #c8d3e2;border-radius:8px;background:white}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:10px;border-bottom:1px solid #ddd}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
}).listen(8877, "127.0.0.1");
