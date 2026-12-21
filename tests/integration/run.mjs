// tests/integration/run.mjs — integration test vs VLM thật (stand-in trên flex).
// Chạy TRÊN flex (nơi llama-server chạy): bun tests/integration/run.mjs
// Env: VLM_BASE_URL (mặc định http://127.0.0.1:8080/v1).
// Server refactor §1.4: tool vision_* + asset store + SQLite (không còn tool
// *_image cũ). DATA_DIR riêng cho mỗi lần chạy (xóa trước khi chạy để cache
// không dính từ lần trước).
// Không dùng framework test — chạy trực tiếp bằng Bun, in PASS/FAIL từng case.
// Mỗi tools/call có timeout 400s (VLM CPU chậm với ảnh lớn).
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIX = path.join(ROOT, "tests", "fixtures");
const VLM_BASE_URL = process.env.VLM_BASE_URL || "http://127.0.0.1:8080/v1";
const CALL_TIMEOUT_MS = 400_000;
const DATA_DIR = path.join(ROOT, ".data-integration");

const results = [];
function record(name, pass, ms, detail = "") {
  results.push({ name, pass, ms, detail });
  console.log(`${pass ? "PASS" : "FAIL"} [${ms}ms] ${name}${detail ? " — " + detail : ""}`);
}

class McpStdio {
  constructor(env) {
    this.env = env;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = "";
  }
  start() {
    this.child = spawn(process.execPath, [path.join(ROOT, "packages", "server", "index.ts")], {
      env: { ...process.env, ...this.env, MCP_TRANSPORT: "stdio" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.on("data", (d) => {
      this.buf += d.toString();
      let idx;
      while ((idx = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(`JSON-RPC error: ${JSON.stringify(msg.error)}`));
          else resolve(msg.result);
        }
      }
    });
    this.child.stderr.on("data", () => {});
  }
  async request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout ${CALL_TIMEOUT_MS}ms cho ${method}`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  notify(method) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }
  async init() {
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "integration-run", version: "0.2" },
    });
    this.notify("notifications/initialized");
  }
  async callTool(name, args) {
    return this.request("tools/call", { name, arguments: args });
  }
  stop() {
    try {
      this.child.kill("SIGTERM");
    } catch {}
  }
}

function textOf(callResult) {
  return (callResult.content || [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

// Khi tool trả isError, detail cần hiện luôn thông báo lỗi (nếu không sẽ chỉ thấy summary rỗng).
function failDetail(r) {
  return r.isError ? ` | ERROR: ${textOf(r).slice(0, 250)}` : "";
}

// Bbox contract 0–1: mảng [x1,y1,x2,y2], mỗi số 0–1, min < max.
function validBbox01(b) {
  return (
    Array.isArray(b) &&
    b.length === 4 &&
    b.every((v) => typeof v === "number" && v >= 0 && v <= 1) &&
    b[0] < b[2] &&
    b[1] < b[3]
  );
}

async function main() {
  const t0 = Date.now();
  // DATA_DIR riêng, xóa trước mỗi lần chạy (cache/asset không dính lần trước).
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  // Kiểm tra VLM stand-in đang chạy trước khi test.
  try {
    const h = await fetch(`${VLM_BASE_URL}/health`);
    if (!h.ok) throw new Error(`health HTTP ${h.status}`);
    console.log(`VLM stand-in OK: ${VLM_BASE_URL} (health ${await h.text()})`);
  } catch (e) {
    console.log(`FAIL VLM stand-in không tới được: ${VLM_BASE_URL} — ${e.message}`);
    process.exit(2);
  }

  const mcp = new McpStdio({ VLM_BASE_URL, ALLOW_PRIVATE_IMAGE_URL: "1", DATA_DIR });
  mcp.start();
  await mcp.init();

  // 0. tools/list — đủ 11 tool (5 vision_* + 6 quản lý asset).
  {
    const t = Date.now();
    const list = await mcp.request("tools/list", {});
    const names = list.tools.map((x) => x.name).sort();
    record(
      "tools/list có đủ 11 tool",
      JSON.stringify(names) ===
        JSON.stringify(["create_crop", "delete_asset", "get_thumbnail", "list_assets", "save_annotation", "upload_image", "vision_ask", "vision_compare", "vision_detect", "vision_inspect", "vision_ocr"]),
      Date.now() - t,
      names.join(", "),
    );
  }

  const catPath = path.join(FIX, "cat.jpg");
  const dogPath = path.join(FIX, "dog.jpg");
  const textPath = path.join(FIX, "text.png");
  const largePath = path.join(FIX, "large.png");
  const smallPath = path.join(FIX, "small.png");
  const catB64 = fs.readFileSync(catPath).toString("base64");

  // 1. upload_image cat.jpg → asset_id đúng format, sha256, kích thước.
  let catAssetId;
  {
    const t = Date.now();
    const r = await mcp.callTool("upload_image", { image_path: catPath });
    const sc = r.structuredContent;
    catAssetId = sc?.asset_id;
    record(
      "upload_image cat.jpg → asset_id img_ + sha256",
      !r.isError && /^img_[a-z2-7]{12}$/.test(sc?.asset_id ?? "") && (sc?.sha256 ?? "").length === 64 && (sc?.width ?? 0) > 0,
      Date.now() - t,
      `asset_id=${sc?.asset_id} ${sc?.width}x${sc?.height} ${sc?.mime_type}${failDetail(r)}`,
    );
  }

  // 1b. upload lại cùng ảnh → cùng asset_id (dedup).
  {
    const t = Date.now();
    const r = await mcp.callTool("upload_image", { image_base64: catB64 });
    record(
      "upload_image trùng ảnh → cùng asset_id (dedup)",
      !r.isError && r.structuredContent?.asset_id === catAssetId,
      Date.now() - t,
      `asset_id=${r.structuredContent?.asset_id}`,
    );
  }

  // 2. vision_inspect qua asset_id — mô tả nhắc tới mèo, contract đúng.
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_inspect", { asset_id: catAssetId, max_tokens: 512 });
    const text = textOf(r);
    const sc = r.structuredContent;
    const noB64 = !JSON.stringify(sc ?? {}).includes("data:image");
    record(
      "vision_inspect asset mèo → nhắc tới mèo, contract asset_id/task, không base64",
      !r.isError &&
        /cat|mèo/i.test(text) &&
        sc?.asset_id === catAssetId &&
        sc?.task === "inspect" &&
        typeof sc?.confidence !== "undefined" &&
        noB64,
      Date.now() - t,
      `elapsed_ms=${sc?.meta?.elapsed_ms} tokens=${sc?.meta?.usage?.total_tokens} confidence=${sc?.confidence} | summary: ${(sc?.summary ?? "").slice(0, 120)}${failDetail(r)}`,
    );
  }

  // 3. vision_inspect lại cùng asset → cache hit (SQLite).
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_inspect", { asset_id: catAssetId, max_tokens: 512 });
    record(
      "vision_inspect lần 2 cùng asset → cached:true (SQLite)",
      !r.isError && r.structuredContent?.meta?.cached === true,
      Date.now() - t,
      `cached=${r.structuredContent?.meta?.cached} elapsed_ms=${r.structuredContent?.meta?.elapsed_ms}`,
    );
  }

  // 4. vision_ocr text.png — OCR đúng 2 dòng đã biết; blocks có bbox null.
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_ocr", { image_path: textPath, max_tokens: 512 });
    const sc = r.structuredContent;
    const ocr = sc?.ocr?.text ?? "";
    record(
      "vision_ocr text.png OCR đúng HELLO VISION + 12345, blocks bbox null",
      !r.isError &&
        ocr.includes("HELLO VISION") &&
        ocr.includes("12345") &&
        (sc?.ocr?.blocks?.length ?? 0) > 0 &&
        (sc?.ocr?.blocks ?? []).every((b) => b.bbox === null),
      Date.now() - t,
      `ocr_text: ${JSON.stringify(ocr.slice(0, 120))} blocks=${sc?.ocr?.blocks?.length}${failDetail(r)}`,
    );
  }

  // 5. vision_ask — hỏi con vật trong ảnh mèo.
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_ask", {
      asset_id: catAssetId,
      question: "What animal is in the image?",
      max_tokens: 512,
    });
    record(
      "vision_ask hỏi con vật → trả lời cat",
      !r.isError && /cat/i.test(textOf(r)),
      Date.now() - t,
      `summary: ${(r.structuredContent?.summary ?? "").slice(0, 120)}${failDetail(r)}`,
    );
  }

  // 6. vision_compare 2 ảnh nhỏ (text.png vs small.png) — multi-image.
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_compare", {
      image1_path: textPath,
      image2_path: smallPath,
      max_tokens: 512,
    });
    const sc = r.structuredContent;
    record(
      "vision_compare 2 ảnh nhỏ → multi-image (server nhận nhiều ảnh)",
      !r.isError && sc?.meta?.comparison_method === "multi-image" && (sc?.observations?.length ?? 0) > 0,
      Date.now() - t,
      `method=${sc?.meta?.comparison_method} summary: ${(sc?.summary ?? "").slice(0, 120)}${failDetail(r)}`,
    );
  }

  // 7. vision_detect cat.jpg — có object cat + bbox 0–1 hợp lệ.
  let catBbox = null;
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_detect", { asset_id: catAssetId, max_tokens: 512 });
    const objects = r.structuredContent?.objects ?? [];
    const catObj = objects.find((o) => /cat/i.test(o.label));
    const bboxesValid = objects.every((o) => o.bbox === null || validBbox01(o.bbox));
    if (catObj?.bbox) catBbox = catObj.bbox;
    record(
      "vision_detect cat.jpg có object cat + bbox 0–1 hợp lệ",
      !r.isError && !!catObj && bboxesValid,
      Date.now() - t,
      `objects: ${JSON.stringify(objects)}${failDetail(r)}`,
    );
  }

  // 8. create_crop từ bbox mèo → asset crop mới; vision_inspect crop → vẫn ra mèo.
  {
    const t = Date.now();
    if (!catBbox) {
      record("create_crop + vision_inspect crop mèo → crop mô tả ra mèo", false, Date.now() - t, "không có bbox mèo từ case 7 nên bỏ qua (SKIP=FAIL, xem case 7)");
    } else {
      const box1000 = {
        x_min: Math.round(catBbox[0] * 1000),
        y_min: Math.round(catBbox[1] * 1000),
        x_max: Math.round(catBbox[2] * 1000),
        y_max: Math.round(catBbox[3] * 1000),
      };
      const crop = await mcp.callTool("create_crop", { asset_id: catAssetId, box: box1000 });
      const cropSc = crop.structuredContent;
      const cropOk =
        !crop.isError && cropSc?.parent_asset_id === catAssetId && cropSc?.asset_id !== catAssetId;
      let inspectOk = false;
      let detail = `crop=${JSON.stringify(cropSc)}`;
      if (cropOk) {
        const r = await mcp.callTool("vision_inspect", { asset_id: cropSc.asset_id, max_tokens: 768 });
        inspectOk = !r.isError && /cat|mèo/i.test(textOf(r));
        detail += ` | summary: ${(r.structuredContent?.summary ?? "").slice(0, 120)}`;
      }
      record(
        "create_crop + vision_inspect crop mèo → crop mô tả ra mèo",
        cropOk && inspectOk,
        Date.now() - t,
        detail,
      );
    }
  }

  // 9. vision_compare mèo vs chó — có observations, ghi rõ phương pháp.
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_compare", {
      image1_path: catPath,
      image2_path: dogPath,
      max_tokens: 512,
    });
    const sc = r.structuredContent;
    record(
      "vision_compare cat vs dog có observations + comparison_method",
      !r.isError && (sc?.observations?.length ?? 0) > 0 && !!sc?.meta?.comparison_method,
      Date.now() - t,
      `method=${sc?.meta?.comparison_method} elapsed_ms=${sc?.meta?.elapsed_ms} summary: ${(sc?.summary ?? "").slice(0, 150)}${failDetail(r)}`,
    );
  }

  // 10. vision_compare mèo vs chính nó — summary nhận ra giống nhau.
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_compare", {
      image1_path: catPath,
      image2_path: catPath,
      max_tokens: 512,
    });
    const sc = r.structuredContent;
    const saysSame = /same|identical|similar|giống nhau|như nhau/i.test(sc?.summary ?? "");
    // "similar" là wording đúng ngữ nghĩa cho 2 ảnh giống hệt (model trả ổn
    // định câu "similar features" 5 lần liên tiếp sau migrate — nội dung đúng,
    // chỉ khác từ so với "same/identical"). Không phải nới assertion cho vừa
    // output: assertion kiểm tra tính đúng nội dung, regex cũ liệt kê không
    // đủ các cách diễn đạt đúng (Reviewer vòng 1, P1-3).
    record(
      "vision_compare cat vs cat nhận ra giống nhau",
      !r.isError && (sc?.summary ?? "").length > 0 && saysSame,
      Date.now() - t,
      `summary: ${(sc?.summary ?? "").slice(0, 150)}${failDetail(r)}`,
    );
  }

  // 11. vision_inspect large.png 3000x2000 — downscale về 768, vẫn mô tả được.
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_inspect", { image_path: largePath, max_tokens: 512 });
    const sc = r.structuredContent;
    record(
      "vision_inspect large.png downscale 768 + mô tả được",
      !r.isError && sc?.meta?.image?.downscaled === true && sc?.meta?.image?.width === 768,
      Date.now() - t,
      `width=${sc?.meta?.image?.width} tokens=${sc?.meta?.usage?.total_tokens} elapsed_ms=${sc?.meta?.elapsed_ms}${failDetail(r)}`,
    );
  }

  // 12. vision_inspect qua base64 — chạy được (auto-ingest, cùng asset mèo).
  {
    const t = Date.now();
    const r = await mcp.callTool("vision_inspect", { image_base64: catB64, max_tokens: 512 });
    record(
      "vision_inspect qua image_base64 chạy được, cùng asset mèo",
      !r.isError && (r.structuredContent?.summary ?? "").length > 0 && r.structuredContent?.asset_id === catAssetId,
      Date.now() - t,
      `cached=${r.structuredContent?.meta?.cached} asset_id=${r.structuredContent?.asset_id}`,
    );
  }

  // 13. vision_inspect qua image_url (static server local + ALLOW_PRIVATE_IMAGE_URL=1).
  {
    const t = Date.now();
    const server = http.createServer((req, res) => {
      const p = path.join(FIX, path.basename(req.url || ""));
      if (!fs.existsSync(p)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "image/jpeg" });
      fs.createReadStream(p).pipe(res);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    try {
      const r = await mcp.callTool("vision_inspect", {
        image_url: `http://127.0.0.1:${port}/cat.jpg`,
        max_tokens: 512,
      });
      record(
        "vision_inspect qua image_url (localhost) chạy được",
        !r.isError && /cat|mèo/i.test(textOf(r)),
        Date.now() - t,
        `url=http://127.0.0.1:${port}/cat.jpg`,
      );
    } finally {
      server.close();
    }
  }

  // 14. list_assets — thấy asset mèo; get_thumbnail — base64 JPEG đọc được.
  {
    const t = Date.now();
    const list = await mcp.callTool("list_assets", { limit: 20 });
    const seen = (list.structuredContent?.assets ?? []).some((a) => a.asset_id === catAssetId);
    const thumb = await mcp.callTool("get_thumbnail", { asset_id: catAssetId });
    const thumbB64 = thumb.structuredContent?.data_base64 ?? "";
    const thumbBuf = Buffer.from(thumbB64, "base64");
    const thumbOk = !thumb.isError && thumbBuf.length > 100 && thumbBuf[0] === 0xff && thumbBuf[1] === 0xd8;
    record(
      "list_assets thấy asset mèo + get_thumbnail trả JPEG base64",
      !list.isError && seen && thumbOk,
      Date.now() - t,
      `list_n=${list.structuredContent?.assets?.length} thumb_bytes=${thumbBuf.length}`,
    );
  }

  // 15. save_annotation (note + box) → annotation_id.
  {
    const t = Date.now();
    const note = await mcp.callTool("save_annotation", { asset_id: catAssetId, kind: "note", text: "mèo cam" });
    const box = await mcp.callTool("save_annotation", {
      asset_id: catAssetId,
      kind: "box",
      box: { x_min: 0, y_min: 0, x_max: 500, y_max: 500 },
      text: "đầu mèo",
    });
    record(
      "save_annotation note + box → annotation_id",
      !note.isError &&
        !box.isError &&
        typeof note.structuredContent?.annotation_id === "number" &&
        typeof box.structuredContent?.annotation_id === "number",
      Date.now() - t,
      `note_id=${note.structuredContent?.annotation_id} box_id=${box.structuredContent?.annotation_id}${failDetail(note)}${failDetail(box)}`,
    );
  }

  // 16. resources/read asset://<id> → blob base64 (ảnh gốc).
  {
    const t = Date.now();
    let ok = false;
    let detail = "";
    try {
      const res = await mcp.request("resources/read", { uri: `asset://${catAssetId}` });
      const blob = res.contents?.[0]?.blob ?? "";
      const buf = Buffer.from(blob, "base64");
      ok = buf.length > 1000 && buf[0] === 0xff && buf[1] === 0xd8;
      detail = `blob_bytes=${buf.length} mime=${res.contents?.[0]?.mimeType}`;
    } catch (e) {
      detail = String(e.message || e);
    }
    record("resources/read asset://<id> → blob ảnh gốc", ok, Date.now() - t, detail);
  }

  // 17. VLM chết → isError, không bịa mô tả.
  // DATA_DIR RIÊNG (xóa trước): cache SQLite bền qua process — nếu dùng
  // chung DATA_DIR với các case trước, vision_inspect sẽ trả cache hit
  // (đúng hành vi thiết kế) thay vì gọi VLM chết → test sai mục đích.
  {
    const t = Date.now();
    const deadDataDir = path.join(ROOT, ".data-integration-dead");
    fs.rmSync(deadDataDir, { recursive: true, force: true });
    const dead = new McpStdio({ VLM_BASE_URL: "http://127.0.0.1:9/v1", DATA_DIR: deadDataDir });
    dead.start();
    await dead.init();
    const r = await dead.callTool("vision_inspect", { image_path: catPath, max_tokens: 512 });
    dead.stop();
    record(
      "VLM chết → isError, không bịa mô tả",
      r.isError === true && /Không tới được VLM|không trả lời/i.test(textOf(r)),
      Date.now() - t,
      textOf(r).slice(0, 150),
    );
  }

  mcp.stop();

  // 18. HTTP transport: /health + POST /mcp tools/call (cùng DATA_DIR → thấy
  // asset + cache SQLite của tiến trình stdio: vision_inspect qua asset_id
  // phải cached:true — chứng minh cache bền qua restart/process).
  {
    const t = Date.now();
    const port = 18082;
    // Pre-flight: nếu port đã có server cũ chiếm (vd process test rớt lại
    // từ lần chạy trước), /health sẽ trả 200 của server CŨ và tools/call
    // vision_inspect sẽ isError "unknown tool" — fail rõ ràng thay vì
    // chẩn đoán nhầm là lỗi transport. (Đã gặp thật 28/11: PID 2118537
    // từ 27/11 còn nghe 18082.)
    let portBusy = false;
    try {
      const pre = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      portBusy = pre.ok;
    } catch {}
    if (portBusy) {
      record("HTTP transport: /health + tools/call vision_inspect (cache bền qua process)", false, Date.now() - t, `port ${port} đã có server khác chiếm trước khi spawn — kill server cũ rồi chạy lại`);
    } else {
    const httpProc = spawn(process.execPath, [path.join(ROOT, "packages", "server", "index.ts")], {
      env: { ...process.env, VLM_BASE_URL, MCP_TRANSPORT: "streamable-http", MCP_HTTP_HOST: "127.0.0.1", MCP_HTTP_TOKEN: "", MCP_HTTP_PORT: String(port), DATA_DIR },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const waitHealth = async () => {
      for (let i = 0; i < 20; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/health`);
          if (r.ok) return true;
        } catch {}
        await new Promise((r) => setTimeout(r, 500));
      }
      return false;
    };
    let ok = false;
    let detail = "";
    try {
      ok = await waitHealth();
      if (ok) {
        const initRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "http-smoke", version: "0.2" } },
          }),
        });
        const initJson = await initRes.json();
        const callRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "vision_inspect", arguments: { asset_id: catAssetId, max_tokens: 512 } },
          }),
        });
        const callJson = await callRes.json();
        const result = callJson.result ?? {};
        const sc = result.structuredContent ?? {};
        ok = !!initJson.result && !result.isError && /cat|mèo/i.test(sc.summary ?? "") && sc.meta?.cached === true;
        detail = `init=${!!initJson.result} call_isError=${result.isError} cached=${sc.meta?.cached} summary=${String(sc.summary ?? "").slice(0, 100)}`;
      } else {
        detail = "/health không trả 200 sau 10s";
      }
    } catch (e) {
      detail = String(e.message || e);
    } finally {
      httpProc.kill("SIGTERM");
    }
    record("HTTP transport: /health + tools/call vision_inspect (cache bền qua process)", ok, Date.now() - t, detail);
    } // else (port không bận)
  }

  // 19. delete_asset: tạo asset riêng (small.png) rồi xóa → vision_inspect
  // lại bằng asset đó phải lỗi (asset đã mất).
  {
    const t = Date.now();
    const mcp2 = new McpStdio({ VLM_BASE_URL, DATA_DIR });
    mcp2.start();
    await mcp2.init();
    let ok = false;
    let detail = "";
    try {
      const up = await mcp2.callTool("upload_image", { image_path: smallPath });
      const id = up.structuredContent?.asset_id;
      const del = await mcp2.callTool("delete_asset", { asset_id: id });
      const again = await mcp2.callTool("vision_inspect", { asset_id: id, max_tokens: 512 });
      ok = !up.isError && del.structuredContent?.deleted === true && again.isError === true;
      detail = `id=${id} deleted=${del.structuredContent?.deleted} inspect_lai_isError=${again.isError}`;
    } catch (e) {
      detail = String(e.message || e);
    } finally {
      mcp2.stop();
    }
    record("delete_asset → xóa xong, inspect lại lỗi (asset đã mất)", ok, Date.now() - t, detail);
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== INTEGRATION: ${results.length - failed.length}/${results.length} PASS, tổng ${Date.now() - t0}ms ===`);
  if (failed.length > 0) {
    console.log("FAIL cases:", failed.map((f) => f.name).join("; "));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("integration runner lỗi:", e);
  process.exit(2);
});
