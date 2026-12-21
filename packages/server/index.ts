#!/usr/bin/env node
// Bootstrap MCP server, tools, resources và các transport.

import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { VISION_APP_RESOURCE_URI } from "./app.js";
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
  const server = new McpServer({ name: "AOT Vision", version: SERVER_VERSION });
  // Tools phân tích ảnh cho model.
  registerVisionInspectTool(server, service);
  registerVisionOcrTool(server, service);
  registerVisionAskTool(server, service);
  registerVisionDetectTool(server, service);
  registerVisionCompareTool(server, service);
  // Tools quản lý asset cho UI.
  registerUploadImageTool(server, service);
  registerCreateCropTool(server, service);
  registerGetThumbnailTool(server, service);
  registerSaveAnnotationTool(server, service);
  registerDeleteAssetTool(server, service);
  registerListAssetsTool(server, service);

  // MCP App resource, đăng ký lazy để stdio không phụ thuộc UI bundle.
  registerAppResource(
    server,
    "AOT Vision",
    VISION_APP_RESOURCE_URI,
    { description: "Interactive image inspection, OCR, detection and comparison UI." },
    async () => {
      const uiDir = path.resolve(
        (process.env.VISION_UI_DIR ?? "").trim() || path.join(process.cwd(), "packages", "vision-ui", "dist"),
      );
      const html = await fs.readFile(path.join(uiDir, "index.html"), "utf8");
      return {
        contents: [{ uri: VISION_APP_RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: html }],
      };
    },
  );

  // Resource asset://<asset_id> đọc ảnh gốc qua resources/read.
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
  console.error(`AOT Vision ${SERVER_VERSION} chạy qua stdio (VLM ${config.vlmBaseUrl})`);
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
  // Từ chối bind ngoài loopback nếu thiếu bearer token.
  if (!isLoopbackHost(config.mcpHttpHost) && !config.mcpHttpToken) {
    console.error(
      `AOT Vision: MCP_HTTP_HOST=${config.mcpHttpHost} không phải loopback nhưng MCP_HTTP_TOKEN chưa đặt — ` +
        `đặt token trước khi bind ra ngoài, hoặc bind 127.0.0.1.`,
    );
    process.exit(1);
  }
  const service = await buildService(config);
  // Phục vụ UI bundle cùng origin với /mcp; thiếu bundle vẫn cho server chạy.
  let uiHtml: string | null = null;
  const uiDir = path.resolve((process.env.VISION_UI_DIR ?? "").trim() || path.join(process.cwd(), "packages", "vision-ui", "dist"));
  try {
    uiHtml = await fs.readFile(path.join(uiDir, "index.html"), "utf8");
    console.error(`AOT Vision: phục vụ web UI tại / (bundle ${path.join(uiDir, "index.html")})`);
  } catch {
    console.error(`AOT Vision: không thấy bundle web UI ở ${path.join(uiDir, "index.html")} — GET / chỉ trả JSON (chạy "bun run build:ui" để có UI).`);
  }
  const httpServer = http.createServer(async (req, res) => {
    // Cho phép UI mở từ origin khác; auth vẫn qua bearer token.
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
        res.end(JSON.stringify({ name: "AOT Vision", version: SERVER_VERSION, mcp: "/mcp", ui: null }));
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
        `AOT Vision ${SERVER_VERSION} chạy qua streamable-http tại http://${config.mcpHttpHost}:${config.mcpHttpPort}/mcp (VLM ${config.vlmBaseUrl})`,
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
  console.error(`AOT Vision: lỗi cấu hình: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  if (config.mcpTransport === "streamable-http") {
    await runHttp(config);
  } else {
    await runStdio(config);
  }
}

main().catch((err) => {
  console.error(`AOT Vision: lỗi khởi động: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
