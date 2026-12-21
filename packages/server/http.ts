import http from 'node:http'
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { getVisionAppHtmlPath } from './app'
import { buildService } from './build-service'
import type { VlmVisionConfig } from './config'
import { createServer, SERVER_VERSION } from './mcp-server'

function writeJson(res: http.ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > 10_485_760) {
        reject(new Error('request body quá lớn (>10MB)'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('request body không phải JSON hợp lệ'))
      }
    })
    req.on('error', reject)
  })
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase()
  return h === '127.0.0.1' || h === '::1' || h === 'localhost' || h === '0:0:0:0:0:0:0:1'
}

export async function runHttp(config: VlmVisionConfig): Promise<void> {
  if (!isLoopbackHost(config.mcpHttpHost) && !config.mcpHttpToken) {
    console.error(
      `AOT Vision: MCP_HTTP_HOST=${config.mcpHttpHost} không phải loopback nhưng MCP_HTTP_TOKEN chưa đặt — ` +
        `đặt token trước khi bind ra ngoài, hoặc bind 127.0.0.1.`,
    )
    process.exit(1)
  }
  const service = await buildService(config)
  // Phục vụ UI bundle cùng origin với /mcp; thiếu bundle vẫn cho server chạy.
  let uiHtml: string | null = null
  const uiHtmlPath = getVisionAppHtmlPath()
  try {
    uiHtml = await Bun.file(uiHtmlPath).text()
    console.error(`AOT Vision: phục vụ web UI tại / (bundle ${uiHtmlPath})`)
  } catch {
    console.error(
      `AOT Vision: không thấy bundle web UI ở ${uiHtmlPath} — GET / chỉ trả JSON (chạy "bun run build:ui" để có UI).`,
    )
  }
  const httpServer = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, Mcp-Session-Id')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    if (req.method === 'GET' && url.pathname === '/health') {
      writeJson(res, 200, { status: 'ok' })
      return
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/ui')) {
      if (uiHtml !== null) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(uiHtml)
      } else {
        writeJson(res, 200, { name: 'AOT Vision', version: SERVER_VERSION, mcp: '/mcp', ui: null })
      }
      return
    }
    if (url.pathname !== '/mcp') {
      writeJson(res, 404, { error: 'not found' })
      return
    }
    if (req.method !== 'POST' && req.method !== 'GET') {
      writeJson(res, 405, { error: 'method not allowed' })
      return
    }
    if (config.mcpHttpToken) {
      const auth = req.headers.authorization ?? ''
      if (auth !== `Bearer ${config.mcpHttpToken}`) {
        writeJson(res, 401, { error: 'unauthorized' })
        return
      }
    }
    // Stateless: một transport + một McpServer mới cho mỗi request.
    // VisionService (client + queue + cache + assets) dùng chung.
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    res.on('close', () => {
      transport.close().catch(() => undefined)
    })
    try {
      const server = createServer(service)
      await server.connect(transport)
      const body = req.method === 'POST' ? await readJsonBody(req) : undefined
      await transport.handleRequest(req, res, body)
    } catch (err) {
      if (!res.headersSent) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
      }
    }
  })
  await new Promise<void>((resolve) => {
    httpServer.listen(config.mcpHttpPort, config.mcpHttpHost, () => {
      console.error(
        `AOT Vision ${SERVER_VERSION} chạy qua streamable-http tại http://${config.mcpHttpHost}:${config.mcpHttpPort}/mcp (VLM ${config.vlmBaseUrl})`,
      )
      resolve()
    })
  })
}
