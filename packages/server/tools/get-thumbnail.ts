import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { VisionService } from '../vision'

export interface GetThumbnailArgs {
  asset_id: string
  size?: number
}

const getThumbnailOutputSchema = z.object({
  asset_id: z.string(),
  mime_type: z.literal('image/jpeg'),
  data_base64: z.string().describe('Thumbnail JPEG base64 (không data-URI prefix).'),
})

export async function handleGetThumbnail(service: VisionService, args: GetThumbnailArgs) {
  const asset = service.assets.get(args.asset_id)
  if (!asset) {
    throw new Error(`asset_id không tồn tại: ${args.asset_id} — upload ảnh trước bằng upload_image.`)
  }
  const size = args.size ?? 320
  const buf = await service.assets.readThumbnail(asset, size)
  return {
    asset_id: asset.asset_id,
    mime_type: 'image/jpeg' as const,
    data_base64: buf.toString('base64'),
  }
}

export function registerGetThumbnailTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    'get_thumbnail',
    {
      title: 'Get an asset thumbnail',
      description:
        'Return a small JPEG thumbnail of an asset as base64 (for display in a UI, not for the model). ' +
        'Give asset_id and optionally size (long edge in px, default 320, 32–1024).',
      inputSchema: z.object({
        asset_id: z.string().min(1, 'asset_id không được rỗng'),
        size: z
          .number()
          .int()
          .min(32)
          .max(1024)
          .optional()
          .describe('Cạnh dài thumbnail (px), mặc định 320.'),
      }),
      outputSchema: getThumbnailOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const output = await handleGetThumbnail(service, args as GetThumbnailArgs)
        return {
          content: [
            {
              type: 'text' as const,
              text: `Thumbnail ${output.asset_id} (${output.data_base64.length} ký tự base64).`,
            },
          ],
          structuredContent: output,
        }
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: `get_thumbnail thất bại: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        }
      }
    },
  )
}
