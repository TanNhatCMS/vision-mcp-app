import type { AnalysisResult } from '@aot-vision/shared/schemas/analysis'
import type { AssetRef } from '@aot-vision/shared/schemas/asset'
import { App } from '@modelcontextprotocol/ext-apps'

export interface ToolCallResult {
  content: { type: string; text?: string }[]
  structuredContent?: unknown
  isError?: boolean
}

export interface AssetListItem extends AssetRef {
  created_at: string
  parent_asset_id: string | null
}

export class McpHttpClient {
  private nextId = 1
  private initialized = false
  private app: App | null = null

  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
  ) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (this.token) h.Authorization = `Bearer ${this.token}`
    return h
  }

  private isEmbeddedApp(): boolean {
    return typeof window !== 'undefined' && window.parent !== window
  }

  private async rpc(method: string, params?: unknown): Promise<unknown> {
    let res: Response
    try {
      res = await fetch(this.baseUrl, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
      })
    } catch (e) {
      throw new Error(
        `không tới được MCP server (${this.baseUrl}) — kiểm tra server có chạy không (${e instanceof Error ? e.message : String(e)})`,
      )
    }
    if (!res.ok) {
      throw new Error(`MCP server trả HTTP ${res.status} — kiểm tra URL/token.`)
    }
    const json = (await res.json()) as { error?: { message?: string }; result?: unknown }
    if (json.error) throw new Error(`MCP lỗi: ${json.error.message ?? JSON.stringify(json.error)}`)
    return json.result
  }

  async initialize(): Promise<void> {
    if (this.initialized) return
    if (this.isEmbeddedApp()) {
      this.app = new App({ name: 'vision-workbench', version: '0.2.0' }, {})
      await this.app.connect()
      this.initialized = true
      return
    }
    await this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'vision-workbench-web', version: '0.2.0' },
    })
    // Notification không cần id, gửi fire-and-forget.
    await fetch(this.baseUrl, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }).catch(() => undefined)
    this.initialized = true
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    await this.initialize()
    if (this.app) {
      return (await this.app.callServerTool({ name, arguments: args })) as ToolCallResult
    }
    const result = (await this.rpc('tools/call', { name, arguments: args })) as ToolCallResult
    return result
  }

  async readResource(uri: string): Promise<{ blob: string; mimeType: string }> {
    await this.initialize()
    if (this.app) {
      const result = await this.app.readServerResource({ uri })
      const first = result.contents?.[0]
      if (!first || !('blob' in first) || !first.blob) throw new Error(`resource không trả blob: ${uri}`)
      return { blob: first.blob, mimeType: first.mimeType ?? 'image/jpeg' }
    }
    const result = (await this.rpc('resources/read', { uri })) as {
      contents?: { blob?: string; mimeType?: string }[]
    }
    const first = result.contents?.[0]
    if (!first?.blob) throw new Error(`resource không trả blob: ${uri}`)
    return { blob: first.blob, mimeType: first.mimeType ?? 'image/jpeg' }
  }

  async listTools(): Promise<string[]> {
    await this.initialize()
    if (this.app) {
      return [
        'vision_inspect',
        'vision_ocr',
        'vision_ask',
        'vision_detect',
        'vision_compare',
        'upload_image',
        'create_crop',
        'get_thumbnail',
        'save_annotation',
        'delete_asset',
        'list_assets',
      ]
    }
    const result = (await this.rpc('tools/list', {})) as { tools?: { name: string }[] }
    return (result.tools ?? []).map((t) => t.name)
  }

  async updateModelContext(payload: Record<string, unknown>): Promise<void> {
    if (this.app) {
      await this.app.updateModelContext({ structuredContent: payload })
      return
    }
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
  }
}

export function buildModelPayload(result: AnalysisResult): Record<string, unknown> {
  return {
    asset_id: result.asset_id,
    task: result.task,
    summary: result.summary,
    ocr_text: result.ocr.text.slice(0, 2000),
    ocr_truncated: result.ocr.text.length > 2000,
    objects: result.objects.slice(0, 10).map((o) => ({ label: o.label, bbox: o.bbox })),
    uncertainties: result.uncertainties,
    cached: result.cached,
    model: result.model,
  }
}
