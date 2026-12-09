// A cloud host that is set up wrong would otherwise just crash, with the reason
// buried in a log. This serves the reason instead, to the browser and the app.
import { createServer, type Server } from 'node:http';

const escape = (text: string): string => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function problemServer(problem: string): Server {
  return createServer((request, response) => {
    if (request.url?.startsWith('/api/')) {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: false, error: problem, problem }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Uncooked needs one fix</title>
<body style="margin:0;padding:32px;font:17px/1.5 system-ui,sans-serif;background:#16102b;color:#efeaff">
<h1>Almost there</h1><p>Uncooked is running, but it can't start Lyra yet:</p>
<p style="padding:16px;border-radius:12px;background:#2b2150">${escape(problem)}</p>
<p>Fix it in your host's environment variables, then restart the service.</p>`);
  });
}
