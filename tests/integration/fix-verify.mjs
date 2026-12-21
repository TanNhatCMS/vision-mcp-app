// fix-verify.mjs — kiểm chứng vòng sửa sau Reviewer vòng 1 (danh-gia.md §3.3).
// Chạy TRÊN FLEX (stand-in vlm-test đang chạy). 2 case, gọi KHÔNG truyền
// max_tokens để dùng default mới (compare 768, crop 768).
// Tiêu chí parse-sạch (nghiêm ngặt): summary KHÔNG phải JSON thô (không bắt
// đầu bằng "{" và không chứa '"summary":'), uncertainties KHÔNG chứa thông
// báo parse fallback, observations của compare không rỗng, completion_tokens
// < trần max_tokens (chứng minh không chạm trần).
import { spawn } from 'node:child_process';
import { writeFileSync, createWriteStream } from 'node:fs';

const SERVER = '/home/kietnt/aot-vision-mcp/packages/server/index.ts';
const FX = '/home/kietnt/aot-vision-mcp/tests/fixtures';
const OUT = '/home/kietnt/aot-vision-mcp/tests/integration/fix-verify.json';
const CALL_TIMEOUT_MS = 330_000;

const FALLBACK_MARKERS = ['không trả JSON đúng dạng', 'không khớp shape yêu cầu'];

function parseClean(structured) {
  const s = structured?.summary ?? '';
  const unc = structured?.uncertainties ?? [];
  const looksLikeRawJson = s.trim().startsWith('{') || s.includes('"summary":');
  const hasFallbackNote = unc.some((u) => FALLBACK_MARKERS.some((m) => u.includes(m)));
  return {
    parseClean: !looksLikeRawJson && !hasFallbackNote,
    looksLikeRawJson,
    hasFallbackNote,
  };
}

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
    this.stderrFile = createWriteStream('/home/kietnt/aot-vision-mcp/tests/integration/fix-verify.stderr.log', { flags: 'w' });
    this.child.stderr.pipe(this.stderrFile);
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
    await this.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fix-verify', version: '0.1.0' } });
    this.notify('notifications/initialized', {});
  }
  async callTool(name, args) {
    const t0 = Date.now();
    const res = await this.call('tools/call', { name, arguments: args });
    const ms = Date.now() - t0;
    return { res, structured: res.structuredContent ?? null, ms };
  }
  kill() { try { this.child.kill('SIGKILL'); } catch {} this.stderrFile.end(); }
}

async function main() {
  const results = [];
  const client = new McpClient('http://127.0.0.1:8080/v1');
  try {
    await client.init();
    log('init OK');
    {
      // Case A: compare text.png vs cat.jpg (Tester case 9 — từng cắt ở 768).
      const { structured, ms } = await client.callTool('compare_images', {
        image1_path: `${FX}/text.png`,
        image2_path: `${FX}/cat.jpg`,
      });
      const pc = parseClean(structured);
      const completion = structured?.meta?.usage?.completion_tokens ?? null;
      const pass = pc.parseClean
        && (structured?.observations?.length ?? 0) > 0
        && completion !== null && completion < 768;
      results.push({
        case: 'A compare text.png vs cat.jpg (default max_tokens 768, shape không objects)',
        pass, ms, completion_tokens: completion, cached: structured?.meta?.cached ?? null,
        summary: structured?.summary ?? '', observations: structured?.observations ?? [],
        uncertainties: structured?.uncertainties ?? [], parseClean: pc,
      });
      log(`${pass ? 'PASS' : 'FAIL'}  A compare  (${ms}ms)  completion=${completion} parseClean=${pc.parseClean} obs=${(structured?.observations ?? []).length} summary="${(structured?.summary ?? '').slice(0, 120)}"`);
    }
    {
      // Case B: crop box mèo {0,0,672,672} (Tester case 7b — từng cắt ở 512).
      const { structured, ms } = await client.callTool('crop_and_inspect', {
        image_path: `${FX}/cat.jpg`,
        box: { x_min: 0, y_min: 0, x_max: 672, y_max: 672 },
      });
      const pc = parseClean(structured);
      const completion = structured?.meta?.usage?.completion_tokens ?? null;
      const pass = pc.parseClean
        && /cat/i.test(structured?.summary ?? '')
        && completion !== null && completion < 768;
      results.push({
        case: 'B crop box mèo {0,0,672,672} (default max_tokens 768, summary 2–3 câu)',
        pass, ms, completion_tokens: completion, cached: structured?.meta?.cached ?? null,
        summary: structured?.summary ?? '', objects: structured?.objects ?? [],
        uncertainties: structured?.uncertainties ?? [], parseClean: pc,
      });
      log(`${pass ? 'PASS' : 'FAIL'}  B crop  (${ms}ms)  completion=${completion} parseClean=${pc.parseClean} summary="${(structured?.summary ?? '').slice(0, 120)}"`);
    }
  } finally {
    client.kill();
  }
  const passed = results.filter((r) => r.pass).length;
  log(`\nTỔNG FIX-VERIFY: ${passed}/${results.length} PASS (parse-sạch)`);
  writeFileSync(OUT, JSON.stringify({ started: new Date().toISOString(), results }, null, 2));
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((e) => { console.error('fix-verify CRASH:', e); process.exit(2); });
