import { registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server'
import { getVisionAppHtmlPath, VISION_APP_RESOURCE_URI } from './app'
import type { VisionService } from './vision'
import { registerVisionInspectTool } from './tools/vision-inspect'
import { registerVisionOcrTool } from './tools/vision-ocr'
import { registerVisionAskTool } from './tools/vision-ask'
import { registerVisionDetectTool } from './tools/vision-detect'
import { registerVisionCompareTool } from './tools/vision-compare'
import { registerUploadImageTool } from './tools/upload-image'
import { registerCreateCropTool } from './tools/create-crop'
import { registerGetThumbnailTool } from './tools/get-thumbnail'
import { registerSaveAnnotationTool } from './tools/save-annotation'
import { registerDeleteAssetTool } from './tools/delete-asset'
import { registerListAssetsTool } from './tools/list-assets'

export const SERVER_VERSION = '0.2.0'

const SERVER_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect x="36" y="36" width="184" height="184" rx="28" fill="#171717" stroke="#F2A93B" stroke-width="12"/><path d="M64 82l22 18-22 18m36 0h28" fill="none" stroke="#F2A93B" stroke-linecap="round" stroke-linejoin="round" stroke-width="10"/><path d="M128 145c-22-27-45-4-45 10s23 37 45 10c22 27 45 4 45-10s-23-37-45-10z" fill="none" stroke="#F2A93B" stroke-width="8"/><circle cx="128" cy="155" r="7" fill="#F2A93B"/></svg>',
)}`

export function createServer(service: VisionService): McpServer {
  const server = new McpServer({
    name: 'AOT Vision',
    version: SERVER_VERSION,
    icons: [{ src: SERVER_ICON, mimeType: 'image/svg+xml', sizes: ['any'] }],
  })
  registerVisionInspectTool(server, service)
  registerVisionOcrTool(server, service)
  registerVisionAskTool(server, service)
  registerVisionDetectTool(server, service)
  registerVisionCompareTool(server, service)
  registerUploadImageTool(server, service)
  registerCreateCropTool(server, service)
  registerGetThumbnailTool(server, service)
  registerSaveAnnotationTool(server, service)
  registerDeleteAssetTool(server, service)
  registerListAssetsTool(server, service)

  // MCP App resource, đăng ký lazy để stdio không phụ thuộc UI bundle.
  registerAppResource(
    server,
    'AOT Vision',
    VISION_APP_RESOURCE_URI,
    { description: 'Interactive image inspection, OCR, detection and comparison UI.' },
    async () => {
      const html = await Bun.file(getVisionAppHtmlPath()).text()
      return {
        contents: [{ uri: VISION_APP_RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: html }],
      }
    },
  )

  server.registerResource(
    'asset',
    new ResourceTemplate('asset://{asset_id}', { list: undefined }),
    { title: 'Asset image', mimeType: 'image/*' },
    async (uri, variables) => {
      const assetId = String(variables.asset_id ?? '')
      const asset = service.assets.get(assetId)
      if (!asset) throw new Error(`asset không tồn tại: ${assetId}`)
      const buf = await service.assets.readFile(asset)
      return {
        contents: [{ uri: uri.href, blob: buf.toString('base64'), mimeType: asset.mime_type }],
      }
    },
  )
  server.registerResource(
    'asset-thumb',
    new ResourceTemplate('asset://{asset_id}/thumb', { list: undefined }),
    { title: 'Asset thumbnail', mimeType: 'image/jpeg' },
    async (uri, variables) => {
      const assetId = String(variables.asset_id ?? '')
      const asset = service.assets.get(assetId)
      if (!asset) throw new Error(`asset không tồn tại: ${assetId}`)
      const buf = await service.assets.readThumbnail(asset, 320)
      return {
        contents: [{ uri: uri.href, blob: buf.toString('base64'), mimeType: 'image/jpeg' }],
      }
    },
  )
  return server
}
