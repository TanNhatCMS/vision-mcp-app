// tester-http.mjs — probe độc lập transport streamable-http (Tester).
// Chạy TRÊN FLEX sau khi MCP server đã chạy với:
//   MCP_TRANSPORT=streamable-http MCP_HTTP_PORT=18082 VLM_BASE_URL=http://127.0.0.1:8080/v1 bun packages/server/index.ts
// Probe: GET /health, rồi POST /mcp (initialize + tools/call inspect_image cat.jpg).
// Ghi tester-http.json cùng thư mục.
const BASE = 'http://127.0.0.1:18082';
const FX = '/home/kietnt/aot-vision-mcp/tests/fixtures';
const OUT = '/home/kietnt/aot-vision-mcp/tests/integration/tester-http.json';
const { writeFileSync } = await import('node:fs');

const results = [];
function record(name, pass, ms, notes) {
  results.push({ case: name, pass, ms, notes });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  (${ms}ms)  ${notes}`);
}

async function rpc(method, params, sessionId) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1e9), method, params }),
    signal: AbortSignal.timeout(330_000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {
    // SSE: lấy dòng data: cuối cùng
    const m = [...text.matchAll(/^data: (.*)$/gm)].pop();
    if (m) { try { json = JSON.parse(m[1]); } catch {} }
  }
  return { status: res.status, sessionId: res.headers.get('mcp-session-id') || sessionId, json, rawHead: text.slice(0, 200) };
}

try {
  // 1. /health
  {
    const t0 = Date.now();
    const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(10_000) });
    const body = await res.text();
    record('H1 GET /health', res.status === 200 && body.includes('"status":"ok"'), Date.now() - t0, `status=${res.status} body=${body}`);
  }
  // 2. initialize + tools/call inspect cat.jpg
  {
    const t0 = Date.now();
    const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'tester-http', version: '0.1.0' } });
    const okInit = init.status === 200 && init.json && !init.json.error;
    let session = init.sessionId;
    let callOk = false;
    let notes = `init_status=${init.status} session=${session || 'none'}`;
    if (okInit) {
      const t1 = Date.now();
      const call = await rpc('tools/call', { name: 'inspect_image', arguments: { image_path: `${FX}/cat.jpg` } }, session);
      const sc = call.json?.result?.structuredContent;
      const s = sc?.summary || '';
      callOk = !!sc && /cat/i.test(s);
      notes += ` | call_ms=${Date.now() - t1} summary="${s.slice(0, 100)}" conf=${sc?.confidence}`;
    } else {
      notes += ` | init_body=${(init.rawHead || '').slice(0, 150)}`;
    }
    record('H2 tools/call inspect via HTTP', okInit && callOk, Date.now() - t0, notes);
  }
} catch (e) {
  record('H? HTTP probe', false, 0, `ngoại lệ: ${e.message}`);
}
const passed = results.filter((r) => r.pass).length;
console.log(`\nTỔNG HTTP: ${passed}/${results.length} PASS`);
writeFileSync(OUT, JSON.stringify({ started: new Date().toISOString(), results }, null, 2));
if (passed !== results.length) process.exitCode = 1;
