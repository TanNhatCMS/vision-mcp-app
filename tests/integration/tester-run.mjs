// tester-run.mjs — integration test ĐỘC LẬP của Tester (chặng 3/4).
// Client MCP JSON-RPC tối giản tự viết (không dùng lại run.mjs của Coder).
// Chạy TRÊN FLEX: bun tester-run.mjs
//   - MCP server: /home/kietnt/aot-vision-mcp/packages/server/index.ts (stdio)
//   - VLM stand-in: http://127.0.0.1:8080/v1 (container vlm-test)
// Kết quả: tester-results.json + tester-run.log cùng thư mục.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const SERVER = '/home/kietnt/aot-vision-mcp/packages/server/index.ts';
const FX = '/home/kietnt/aot-vision-mcp/tests/fixtures';
const OUT_JSON = '/home/kietnt/aot-vision-mcp/tests/integration/tester-results.json';
const OUT_LOG = '/home/kietnt/aot-vision-mcp/tests/integration/tester-run.log';
const VLM = 'http://127.0.0.1:8080/v1';
const DEAD = 'http://127.0.0.1:9/v1';
const CALL_TIMEOUT_MS = 330_000;
const EXPECTED_TOOLS = ['answer_about_image', 'compare_images', 'crop_and_inspect', 'detect_objects', 'extract_text', 'inspect_image'];

const logLines = [];
function log(s) { const line = `[${new Date().toISOString()}] ${s}`; logLines.push(line); console.log(line); }

class McpClient {
  constructor(env) {
    this.env = env;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.spawn();
  }
  spawn() {
    this.child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, VLM_BASE_URL: this.env, MCP_TRANSPORT: 'stdio' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stderr.on('data', (d) => { /* server log: bỏ qua, không in ra stdout */ });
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
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout ${CALL_TIMEOUT_MS}ms cho ${method}`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  notify(method, params) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  async init() {
    await this.call('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'tester-run', version: '0.1.0' },
    });
    this.notify('notifications/initialized', {});
  }
  async listTools() { return (await this.call('tools/list', {})).tools; }
  async callTool(name, args) {
    const t0 = Date.now();
    const res = await this.call('tools/call', { name, arguments: args });
    const ms = Date.now() - t0;
    // Kết quả có cấu trúc nằm ở field structuredContent của CallToolResult
    // (text block chỉ là bản render cho người đọc — KHÔNG parse JSON từ đó).
    const rawText = (res.content || []).map((c) => c.text || '').join('\n');
    let structured = res.structuredContent ?? null;
    if (!structured) {
      try { structured = JSON.parse(rawText); } catch { structured = null; }
    }
    return { res, structured, rawText, ms };
  }
  kill() { try { this.child.kill('SIGKILL'); } catch {} }
}

const results = [];
function record(name, pass, ms, notes, extra) {
  results.push({ case: name, pass, ms, notes, ...(extra || {}) });
  log(`${pass ? 'PASS' : 'FAIL'}  ${name}  (${ms}ms)  ${notes}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  log('tester-run start. VLM=' + VLM);
  const client = new McpClient(VLM);
  try {
    await client.init();
    log('init OK');

    // 1. tools/list
    {
      const t0 = Date.now();
      const tools = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      const ok = JSON.stringify(names) === JSON.stringify([...EXPECTED_TOOLS].sort());
      record('1 tools/list', ok, Date.now() - t0, `tools=${names.join(',')}`);
    }

    // 2. inspect cat.jpg (path) — cold
    let catSummary = '';
    {
      const { structured, ms } = await client.callTool('inspect_image', { image_path: `${FX}/cat.jpg` });
      const s = structured?.summary || '';
      catSummary = s;
      const ok = !!structured && s.length > 20 && /cat/i.test(s);
      record('2 inspect cat.jpg (path, cold)', ok, ms,
        `summary="${s.slice(0, 120)}" conf=${structured?.confidence} tokens=${structured?.meta?.usage?.total_tokens} downscaled=${structured?.meta?.image?.downscaled}`);
    }

    // 3. inspect lại — cache hit
    {
      const { structured, ms } = await client.callTool('inspect_image', { image_path: `${FX}/cat.jpg` });
      const ok = structured?.meta?.cached === true && ms < 5000;
      record('3 inspect cat.jpg lần 2 (cache)', ok, ms, `cached=${structured?.meta?.cached} elapsed_ms=${structured?.meta?.elapsed_ms}`);
    }

    // 4. OCR text.png
    {
      const { structured, ms } = await client.callTool('extract_text', { image_path: `${FX}/text.png` });
      const ocr = structured?.ocr_text || '';
      const hasAll = ocr.includes('HELLO VISION') && ocr.includes('12345') && ocr.includes('quick brown fox');
      record('4 extract_text text.png', hasAll, ms, `ocr_text=${JSON.stringify(ocr)}`);
    }

    // 5. answer_about_image — con vật là gì? (field là `question`, không phải `prompt`)
    {
      const { structured, ms } = await client.callTool('answer_about_image', {
        image_path: `${FX}/cat.jpg`,
        question: 'What animal is in this image? Answer with one word.',
      });
      const s = structured?.summary || '';
      record('5 answer_about_image (con vật?)', /cat/i.test(s), ms, `summary="${s.slice(0, 120)}"`);
    }

    // 6. detect_objects cat.jpg
    let box = null;
    {
      const { structured, ms } = await client.callTool('detect_objects', { image_path: `${FX}/cat.jpg` });
      const objs = structured?.objects || [];
      const o = objs[0];
      const boxOk = o && o.box && [o.box.x_min, o.box.y_min, o.box.x_max, o.box.y_max].every((v) => typeof v === 'number' && v >= 0 && v <= 1000) && o.box.x_min < o.box.x_max && o.box.y_min < o.box.y_max;
      if (o && boxOk) box = o.box;
      record('6 detect_objects cat.jpg', objs.length >= 1 && boxOk && /cat/i.test(o.label || ''), ms,
        `objects=${JSON.stringify(objs)} uncertainties=${JSON.stringify(structured?.uncertainties || [])}`);
    }

    // 7. crop box từ case 6 rồi mô tả — box đúng vùng thì vẫn ra mèo
    // (box là OBJECT {x_min,y_min,x_max,y_max} theo schema của tool, không phải mảng)
    if (box) {
      const { structured, ms } = await client.callTool('crop_and_inspect', {
        image_path: `${FX}/cat.jpg`,
        box: { x_min: box.x_min, y_min: box.y_min, x_max: box.x_max, y_max: box.y_max },
      });
      const s = structured?.summary || '';
      record('7 crop_and_inspect box case 6', /cat/i.test(s), ms,
        `box=${JSON.stringify(box)} summary="${s.slice(0, 120)}" crop=${JSON.stringify(structured?.meta?.crop || {})}`);
    } else {
      record('7 crop_and_inspect box case 6', false, 0, 'SKIP: case 6 không trả box hợp lệ');
    }

    // 8. compare cat vs dog — multi-image, 1 request
    {
      const { structured, ms } = await client.callTool('compare_images', {
        image1_path: `${FX}/cat.jpg`,
        image2_path: `${FX}/dog.jpg`,
      });
      const s = structured?.summary || '';
      const method = structured?.meta?.comparison_method;
      const ok = method === 'multi-image' && /cat/i.test(s) && /dog/i.test(s);
      record('8 compare cat vs dog', ok, ms,
        `method=${method} summary="${s.slice(0, 160)}" uncertainties=${JSON.stringify(structured?.uncertainties || [])}`);
    }

    // 9. compare text.png (tài liệu) vs cat.jpg (ảnh chụp) — 2 loại khác rõ
    {
      const { structured, ms } = await client.callTool('compare_images', {
        image1_path: `${FX}/text.png`,
        image2_path: `${FX}/cat.jpg`,
      });
      const s = (structured?.summary || '') + ' ' + (structured?.observations || []).join(' ');
      const method = structured?.meta?.comparison_method;
      // Ghi nhận nội dung đúng/sai như quan sát, không fail chỉ vì model lẫn thuộc tính (giới hạn đã biết của model 3B).
      const mentionsText = /text|letter|word|HELLO/i.test(s);
      const mentionsCat = /cat/i.test(s);
      record('9 compare text.png vs cat.jpg', method === 'multi-image' && s.trim().length > 20, ms,
        `method=${method} mentionsText=${mentionsText} mentionsCat=${mentionsCat} summary="${(structured?.summary || '').slice(0, 200)}"`);
    }

    // 10. detect trên collage mèo+chó — ảnh đông đối tượng
    {
      const { structured, ms } = await client.callTool('detect_objects', { image_path: `${FX}/collage.png` });
      const objs = structured?.objects || [];
      const labels = objs.map((o) => o.label);
      const hasCat = labels.some((l) => /cat/i.test(l));
      const hasDog = labels.some((l) => /dog/i.test(l));
      record('10 detect_objects collage (mèo+chó)', objs.length >= 1 && (hasCat || hasDog), ms,
        `count=${objs.length} labels=${JSON.stringify(labels)} bothFound=${hasCat && hasDog} objects=${JSON.stringify(objs)}`);
    }

    // 11. inspect base64 — cùng hash ảnh case 2 → cache hit, đường base64 hoạt động
    {
      const b64 = readFileSync(`${FX}/cat.jpg`).toString('base64');
      const { structured, ms } = await client.callTool('inspect_image', { image_base64: b64 });
      const ok = !!structured && structured.meta?.cached === true;
      record('11 inspect cat.jpg base64', ok, ms, `cached=${structured?.meta?.cached} summary_len=${(structured?.summary || '').length}`);
    }
  } finally {
    client.kill();
  }

  // 12. VLM chết → isError, không bịa mô tả
  {
    const dead = new McpClient(DEAD);
    try {
      await dead.init();
      const t0 = Date.now();
      const { res, ms } = await dead.callTool('inspect_image', { image_path: `${FX}/cat.jpg` });
      const isErr = res.isError === true;
      const text = (res.content || []).map((c) => c.text || '').join(' ');
      const noFabrication = !/cat|mèo|orange/i.test(text) || /VLM|không|failed|error/i.test(text);
      record('12 VLM chết → isError', isErr && noFabrication, Date.now() - t0,
        `isError=${res.isError} text="${text.slice(0, 160)}"`);
    } catch (e) {
      record('12 VLM chết → isError', false, 0, `ngoại lệ client: ${e.message}`);
    } finally {
      dead.kill();
    }
  }

  const passed = results.filter((r) => r.pass).length;
  log(`\nTỔNG: ${passed}/${results.length} PASS`);
  writeFileSync(OUT_JSON, JSON.stringify({ started: new Date().toISOString(), results }, null, 2));
  writeFileSync(OUT_LOG, logLines.join('\n') + '\n');
  log(`ghi ${OUT_JSON}`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((e) => { console.error('tester-run CRASH:', e); process.exit(2); });
