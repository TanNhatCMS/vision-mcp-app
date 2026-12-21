import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { VisionService } from '../vision'

export interface DeleteAssetArgs {
  asset_id: string
}

const deleteAssetOutputSchema = z.object({
  deleted: z.literal(true),
  asset_id: z.string(),
})

export async function handleDeleteAsset(service: VisionService, args: DeleteAssetArgs) {
  const ok = await service.assets.delete(args.asset_id)
  if (!ok) {
    throw new Error(`asset_id không tồn tại: ${args.asset_id} — không có gì để xóa.`)
  }
  return { deleted: true as const, asset_id: args.asset_id }
}

export function registerDeleteAssetTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    'delete_asset',
    {
      title: 'Delete an asset',
      description:
        'Delete an asset: its stored file, thumbnail, annotations, and related cache rows. ' +
        'Child crops are NOT deleted with it (a crop is an independent asset — delete it separately). ' +
        'This is destructive and cannot be undone.',
      inputSchema: z.object({
        asset_id: z.string().min(1, 'asset_id không được rỗng'),
      }),
      outputSchema: deleteAssetOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const output = await handleDeleteAsset(service, args as DeleteAssetArgs)
        return {
          content: [{ type: 'text' as const, text: `Đã xóa asset ${output.asset_id}.` }],
          structuredContent: output,
        }
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: `delete_asset thất bại: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        }
      }
    },
  )
}
