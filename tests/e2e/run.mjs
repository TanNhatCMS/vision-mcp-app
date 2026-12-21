// E2E test for the real streamable-http server.
// The only mocked boundary is the upstream VLM, so this test is deterministic
// and does not require a model or a running external service.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURE = path.join(ROOT, "tests", "fixtures", "small.png");
const SERVER = path.join(ROOT, "dist", "index.js");
const UI_DIR = path.join(ROOT, "apps", "vision-ui", "dist");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

async function rpc(baseUrl, method, params) {
  rpc.nextId = (rpc.nextId ?? 0) + 1;
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc.nextId, method, params }),
  });
  const raw = await response.text();
  assert(response.ok, `${method}: HTTP ${response.status} ${raw}`);
  const body = JSON.parse(raw);
  assert(!body.error, `${method}: ${JSON.stringify(body.error)}`);
  return body.result;
}

async function waitFor(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The child may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout waiting for ${url}`);
}

const vlm = createServer(async (req, res) => {
  if (req.url === "/v1/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404);
    res.end();
    return;
  }
  for await (const _chunk of req) {
    // Consume the request body so the connection can be reused/closed cleanly.
  }
  const content = JSON.stringify({
    summary: "A small test image containing a blue square.",
    objects: [{ label: "blue square", bbox: [0.1, 0.1, 0.9, 0.9], confidence: 0.99 }],
    ocr_text: "",
    observations: [],
    uncertainties: [],
    confidence: 0.99,
  });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  }));
});

let app;
let dataDir;
try {
  const vlmPort = await listen(vlm);
  dataDir = await mkdtemp(path.join(os.tmpdir(), "aot-vision-e2e-"));
  const portProbe = createServer();
  const appPort = await listen(portProbe);
  await new Promise((resolve) => portProbe.close(resolve));
  app = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      VLM_PROVIDER: "openai-compatible",
      VLM_BASE_URL: `http://127.0.0.1:${vlmPort}/v1`,
      VLM_API_KEY: "",
      MCP_TRANSPORT: "streamable-http",
      MCP_HTTP_TOKEN: "",
      MCP_HTTP_HOST: "127.0.0.1",
      MCP_HTTP_PORT: String(appPort),
      DATA_DIR: dataDir,
      VISION_UI_DIR: UI_DIR,
      VLM_TIMEOUT_MS: "10000",
    },
  });

  let stderr = "";
  app.stderr.setEncoding("utf8");
  app.stderr.on("data", (chunk) => { stderr += chunk; });
  const baseUrl = `http://127.0.0.1:${appPort}`;
  await waitFor(`${baseUrl}/health`);

  const health = await (await fetch(`${baseUrl}/health`)).json();
  assert(health.status === "ok", "health endpoint did not return ok");

  const uiResponse = await fetch(baseUrl);
  const ui = await uiResponse.text();
  assert(uiResponse.headers.get("content-type")?.includes("text/html"), "root did not serve HTML");
  assert(ui.includes("id=\"root\""), "root did not serve the app UI");

  const initialized = await rpc(baseUrl, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "e2e", version: "1.0.0" },
  });
  assert(initialized.serverInfo?.name === "AOT Vision", "MCP initialize returned wrong server");

  const tools = await rpc(baseUrl, "tools/list", {});
  const names = new Set(tools.tools.map((tool) => tool.name));
  for (const name of ["upload_image", "list_assets", "get_thumbnail", "vision_inspect", "save_annotation", "delete_asset"]) {
    assert(names.has(name), `missing MCP tool ${name}`);
  }

  const imageBase64 = (await readFile(FIXTURE)).toString("base64");
  const uploaded = await rpc(baseUrl, "tools/call", { name: "upload_image", arguments: { image_base64: imageBase64 } });
  const asset = uploaded.structuredContent;
  assert(/^img_[a-z2-7]{12}$/.test(asset.asset_id), "upload did not return a valid asset id");

  const listed = await rpc(baseUrl, "tools/call", { name: "list_assets", arguments: {} });
  assert(listed.structuredContent.assets.some((item) => item.asset_id === asset.asset_id), "uploaded asset missing from list");

  const thumbnail = await rpc(baseUrl, "tools/call", { name: "get_thumbnail", arguments: { asset_id: asset.asset_id } });
  assert(thumbnail.structuredContent.mime_type === "image/jpeg" && thumbnail.structuredContent.data_base64.length > 20, "thumbnail was not returned");

  const inspected = await rpc(baseUrl, "tools/call", { name: "vision_inspect", arguments: { asset_id: asset.asset_id, max_tokens: 256 } });
  assert(inspected.structuredContent.task === "inspect", "vision inspect returned wrong task");
  assert(inspected.structuredContent.objects[0].label === "blue square", "mock VLM result was not normalized");

  const annotation = await rpc(baseUrl, "tools/call", { name: "save_annotation", arguments: { asset_id: asset.asset_id, kind: "note", text: "E2E note" } });
  assert(annotation.structuredContent.annotation_id > 0, "annotation was not persisted");

  const deleted = await rpc(baseUrl, "tools/call", { name: "delete_asset", arguments: { asset_id: asset.asset_id } });
  assert(deleted.structuredContent.deleted === true, "asset was not deleted");
  const afterDelete = await rpc(baseUrl, "tools/call", { name: "list_assets", arguments: {} });
  assert(!afterDelete.structuredContent.assets.some((item) => item.asset_id === asset.asset_id), "deleted asset remained in list");

  console.log("PASS E2E streamable-http + web UI + asset lifecycle");
} finally {
  if (app && app.exitCode === null) app.kill("SIGTERM");
  if (app && app.exitCode === null) await new Promise((resolve) => app.once("exit", resolve));
  await new Promise((resolve) => vlm.close(resolve));
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
}
