// tester-probe.mjs — probe bổ sung của Tester cho 2 case chạy lỗi do script
// chính truyền sai tham số (case 5: `prompt` thay vì `question`; case 7: box
// dạng mảng thay vì object). Chạy TRÊN FLEX sau khi tester-run.mjs xong.
// Box {0,0,672,672} lấy từ case 6 do chính Tester đo (detect_objects cat.jpg).
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const SERVER = '/home/kietnt/aot-vision-mcp/packages/server/index.ts';
const FX = '/home/kietnt/aot-vision-mcp/tests/fixtures';
const OUT = '/home/kietnt/aot-vision-mcp/tests/integration/tester-probe.json';
const CALL_TIMEOUT_MS = 330_000;

const logLines = [];
function log(s) { const line = `[${new Date().toISOString()}] ${s}`; logLines.push(line); console.log(line); }

class McpClient {
  constructor(env) {
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, VLM_BASE_URL: env, MCP_TRANSPORT: 'stdio' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stderr.on('data', () => {});
    this.child.stdout.on('data', (d) => {
      this.buf += d.toString();
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject, timer } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(timer);
          if (msg.error) reject(new Error(`JSON-RPC error ${msg.error.code}: ${msg.error.message}`));
          else resolve(msg.result);
        }
      }
    });
    this.child.on('exit', (code) => {
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(`server exit code ${code}`)); }
      this.pending.clear();
    });
  }
  call(method, params) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout ${CALL_TIMEOUT_MS}ms cho ${method}`)); }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  notify(method, params) { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); }
  async init() {
    await this.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'tester-probe', version: '0.1.0' } });
    this.notify('notifications/initialized', {});
  }
  async callTool(name, args) {
    const t0 = Date.now();
    const res = await this.call('tools/call', { name, arguments: args });
    const ms = Date.now() - t0;
    const rawText = (res.content || []).map((c) => c.text || '').join('\n');
    return { res, structured: res.structuredContent ?? null, rawText, ms };
  }
  kill() { try { this.child.kill('SIGKILL'); } catch {} }
}

async function main() {
  const results = [];
  const client = new McpClient('http://127.0.0.1:8080/v1');
  try {
    await client.init();
    log('init OK');
    {
      const { structured, rawText, ms } = await client.callTool('answer_about_image', {
        image_path: `${FX}/cat.jpg`,
        question: 'What animal is in this image? Answer with one word.',
      });
      const s = structured?.summary || '';
      const pass = /cat/i.test(s);
      results.push({ case: '5b answer_about_image (question)', pass, ms, summary: s, rawText: pass ? undefined : rawText.slice(0, 300) });
      log(`${pass ? 'PASS' : 'FAIL'}  5b answer_about_image  (${ms}ms)  summary="${s.slice(0, 120)}"`);
    }
    {
      const { structured, rawText, ms } = await client.callTool('crop_and_inspect', {
        image_path: `${FX}/cat.jpg`,
        box: { x_min: 0, y_min: 0, x_max: 672, y_max: 672 },
      });
      const s = structured?.summary || '';
      const pass = /cat/i.test(s);
      results.push({ case: '7b crop_and_inspect box object', pass, ms, summary: s, crop: structured?.meta?.crop || null, rawText: pass ? undefined : rawText.slice(0, 300) });
      log(`${pass ? 'PASS' : 'FAIL'}  7b crop_and_inspect  (${ms}ms)  summary="${s.slice(0, 120)}" crop=${JSON.stringify(structured?.meta?.crop || {})}`);
    }
  } finally {
    client.kill();
  }
  const passed = results.filter((r) => r.pass).length;
  log(`\nTỔNG PROBE: ${passed}/${results.length} PASS`);
  writeFileSync(OUT, JSON.stringify({ started: new Date().toISOString(), results }, null, 2));
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((e) => { console.error('tester-probe CRASH:', e); process.exit(2); });
