#!/usr/bin/env node
// index.ts — bootstrap vlm-vision MCP server (server-only + web UI độc lập,
// ke-hoach-app.md §1.4 — KHÔNG dùng MCP Apps vì user không dùng OpenClaw).
// 5 tool vision_* (model) + 6 tool quản lý asset (web UI gọi qua
// streamable-http; ở chế độ server-only chưa có visibility ["app"] — xem
// thay-doi-app.md). Ảnh đọc qua resource asset://<id> (blob base64).
// Transport chọn bằng env MCP_TRANSPORT: stdio (mặc định) hoặc streamable-http.
// Log ra stderr (stdout là kênh protocol khi chạy stdio).

import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { loadConfigFromProcess, type VlmVisionConfig } from "./config.js";
import { VisionDb, CacheStore } from "./db.js";
import { AssetStore } from "./assets.js";
import { VlmClient, VlmQueue } from "./vlm-client.js";
import { VisionService } from "./vision.js";
import { registerVisionInspectTool } from "./tools/vision-inspect.js";
import { registerVisionOcrTool } from "./tools/vision-ocr.js";
import { registerVisionAskTool } from "./tools/vision-ask.js";
import { registerVisionDetectTool } from "./tools/vision-detect.js";
import { registerVisionCompareTool } from "./tools/vision-compare.js";
import { registerUploadImageTool } from "./tools/upload-image.js";
import { registerCreateCropTool } from "./tools/create-crop.js";
import { registerGetThumbnailTool } from "./tools/get-thumbnail.js";
import { registerSaveAnnotationTool } from "./tools/save-annotation.js";
import { registerDeleteAssetTool } from "./tools/delete-asset.js";
import { registerListAssetsTool } from "./tools/list-assets.js";

export const SERVER_VERSION = "0.2.0";

function createServer(service: VisionService): McpServer {
  const server = new McpServer({ name: "vlm-vision", version: SERVER_VERSION });
  // 5 tool vision (model gọi được).
  registerVisionInspectTool(server, service);
  registerVisionOcrTool(server, service);
  registerVisionAskTool(server, service);
  registerVisionDetectTool(server, service);
  registerVisionCompareTool(server, service);
  // 6 tool quản lý asset (web UI gọi; chưa có visibility ["app"] vì không
  // cài ext-apps — xem thay-doi-app.md).
  registerUploadImageTool(server, service);
  registerCreateCropTool(server, service);
  registerGetThumbnailTool(server, service);
  registerSaveAnnotationTool(server, service);
  registerDeleteAssetTool(server, service);
  registerListAssetsTool(server, service);

  // Resource asset://<asset_id> — ảnh gốc (blob base64); web UI đọc qua
  // resources/read thay vì fetch HTTP trực tiếp (không có URL public tới file).
  server.registerResource(
    "asset",
    new ResourceTemplate("asset://{asset_id}", { list: undefined }),
    { title: "Asset image", mimeType: "image/*" },
    async (uri, variables) => {
      const assetId = String(variables.asset_id ?? "");
      const asset = service.assets.get(assetId);
      if (!asset) throw new Error(`asset không tồn tại: ${assetId}`);
      const buf = await service.assets.readFile(asset);
      return {
        contents: [{ uri: uri.href, blob: buf.toString("base64"), mimeType: asset.mime_type }],
      };
    },
  );
  server.registerResource(
    "asset-thumb",
    new ResourceTemplate("asset://{asset_id}/thumb", { list: undefined }),
    { title: "Asset thumbnail", mimeType: "image/jpeg" },
    async (uri, variables) => {
      const assetId = String(variables.asset_id ?? "");
      const asset = service.assets.get(assetId);
      if (!asset) throw new Error(`asset không tồn tại: ${assetId}`);
      const buf = await service.assets.readThumbnail(asset, 320);
      return {
        contents: [{ uri: uri.href, blob: buf.toString("base64"), mimeType: "image/jpeg" }],
      };
    },
  );
  return server;
}

async function buildService(config: VlmVisionConfig): Promise<VisionService> {
  await fs.mkdir(config.dataDir, { recursive: true });
  const db = VisionDb.open(path.join(config.dataDir, "vision.db"));
  const cache = new CacheStore(db, config.vlmCacheMaxEntries);
  const assets = new AssetStore(db, config.assetDir, config.vlmMaxImageBytes);
  await assets.init();
  const vlm = new VlmClient({
    provider: config.vlmProvider,
    baseUrl: config.vlmBaseUrl,
    model: config.vlmModel,
    apiKey: config.vlmApiKey,
    timeoutMs: config.vlmTimeoutMs,
  });
  return new VisionService({
    vlm,
    queue: new VlmQueue(config.vlmQueueMax),
    imageDeps: {
      maxBytes: config.vlmMaxImageBytes,
      maxLongEdge: config.vlmMaxLongEdge,
      fetchTimeoutMs: config.vlmFetchTimeoutMs,
      allowPrivateUrls: config.allowPrivateImageUrl,
    },
    cache,
    assets,
    compareLongEdge: config.vlmCompareLongEdge,
  });
}

async function runStdio(config: VlmVisionConfig): Promise<void> {
  const server = createServer(await buildService(config));
  await server.connect(new StdioServerTransport());
  console.error(`vlm-vision ${SERVER_VERSION} chạy qua stdio (VLM ${config.vlmBaseUrl})`);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 10_485_760) {
        reject(new Error("request body quá lớn (>10MB)"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("request body không phải JSON hợp lệ"));
      }
    });
    req.on("error", reject);
  });
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "127.0.0.1" || h === "::1" || h === "localhost" || h === "0:0:0:0:0:0:0:1";
}

async function runHttp(config: VlmVisionConfig): Promise<void> {
  // Bind ngoài loopback mà không đặt MCP_HTTP_TOKEN → từ chối chạy
  // (fail-closed: asset không được lộ ra ngoài khi chưa có auth).
  if (!isLoopbackHost(config.mcpHttpHost) && !config.mcpHttpToken) {
    console.error(
      `vlm-vision: MCP_HTTP_HOST=${config.mcpHttpHost} không phải loopback nhưng MCP_HTTP_TOKEN chưa đặt — ` +
        `đặt token trước khi bind ra ngoài, hoặc bind 127.0.0.1.`,
    );
    process.exit(1);
  }
  const service = await buildService(config);
  // Web UI độc lập: phục vụ file apps/vision-ui/dist/index.html (đã build
  // 1 file, vite-plugin-singlefile) tại GET / và GET /ui — cùng origin với
  // /mcp nên browser không cần CORS. VISION_UI_DIR ghi đè vị trí bundle
  // (mặc định <cwd>/apps/vision-ui/dist). Không có bundle → GET / trả JSON
  // mô tả server (server vẫn chạy bình thường).
  let uiHtml: string | null = null;
  const uiDir = path.resolve((process.env.VISION_UI_DIR ?? "").trim() || path.join(process.cwd(), "apps", "vision-ui", "dist"));
  try {
    uiHtml = await fs.readFile(path.join(uiDir, "index.html"), "utf8");
    console.error(`vlm-vision: phục vụ web UI tại / (bundle ${path.join(uiDir, "index.html")})`);
  } catch {
    console.error(`vlm-vision: không thấy bundle web UI ở ${path.join(uiDir, "index.html")} — GET / chỉ trả JSON (chạy "bun run build:ui" để có UI).`);
  }
  const httpServer = http.createServer(async (req, res) => {
    // CORS cho trường hợp UI mở từ nơi khác (vite preview/file://):
    // server single-user local; auth (nếu có) vẫn qua Bearer token.
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization, Mcp-Session-Id");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/ui")) {
      if (uiHtml !== null) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(uiHtml);
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "vlm-vision", version: SERVER_VERSION, mcp: "/mcp", ui: null }));
      }
      return;
    }
    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    if (req.method !== "POST" && req.method !== "GET") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return;
    }
    if (config.mcpHttpToken) {
      const auth = req.headers.authorization ?? "";
      if (auth !== `Bearer ${config.mcpHttpToken}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
    }
    // Stateless: một transport + một McpServer mới cho mỗi request.
    // VisionService (client + queue + cache + assets) dùng chung.
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      transport.close().catch(() => undefined);
    });
    try {
      const server = createServer(service);
      await server.connect(transport);
      const body = req.method === "POST" ? await readJsonBody(req) : undefined;
      await transport.handleRequest(req, res, body);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    }
  });
  await new Promise<void>((resolve) => {
    httpServer.listen(config.mcpHttpPort, config.mcpHttpHost, () => {
      console.error(
        `vlm-vision ${SERVER_VERSION} chạy qua streamable-http tại http://${config.mcpHttpHost}:${config.mcpHttpPort}/mcp (VLM ${config.vlmBaseUrl})`,
      );
      resolve();
    });
  });
}

async function main(): Promise<void> {
  let config: VlmVisionConfig;
  try {
    config = loadConfigFromProcess();
  } catch (err) {
    console.error(`vlm-vision: lỗi cấu hình: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  if (config.mcpTransport === "streamable-http") {
    await runHttp(config);
  } else {
    await runStdio(config);
  }
}

main().catch((err) => {
  console.error(`vlm-vision: lỗi khởi động: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
