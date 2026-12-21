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

export function createServer(service: VisionService): McpServer {
  const server = new McpServer({ name: 'AOT Vision', version: SERVER_VERSION })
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
