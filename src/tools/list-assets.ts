// tools/list-assets.ts — liệt kê asset đã ingest (ke-hoach-app.md §3.4,
// tool ĐỀ XUẤT THÊM trong kế hoạch — giữ lại vì web UI cần mục "Chọn ảnh
// từ workspace": liệt kê ảnh đã upload trước đó).
// Chỉ liệt kê asset đã ingest, KHÔNG duyệt filesystem server.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { assetRefSchema } from "../../shared/schemas/asset.js";
import type { VisionService } from "../vision.js";

export interface ListAssetsArgs {
  limit?: number;
}

const listAssetsOutputSchema = z.object({
  assets: z.array(
    assetRefSchema.extend({
      created_at: z.string(),
      parent_asset_id: z.string().nullable().describe("null nếu không phải crop."),
    }),
  ),
});

export async function handleListAssets(service: VisionService, args: ListAssetsArgs) {
  const limit = args.limit ?? 20;
  const rows = service.assets.list(limit);
  return {
    assets: rows.map((r) => ({
      asset_id: r.asset_id,
      width: r.width,
      height: r.height,
      sha256: r.sha256,
      mime_type: r.mime_type,
      created_at: r.created_at,
      parent_asset_id: r.parent_asset_id,
    })),
  };
}

export function registerListAssetsTool(server: McpServer, service: VisionService): void {
  server.registerTool(
    "list_assets",
    {
      title: "List uploaded assets",
      description:
        "List previously uploaded assets (newest first). Only lists assets already ingested through this server — it does not browse the server filesystem.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).optional().describe("Số asset tối đa, mặc định 20."),
      }),
      outputSchema: listAssetsOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const output = await handleListAssets(service, args as ListAssetsArgs);
        return {
          content: [{ type: "text" as const, text: `${output.assets.length} asset.` }],
          structuredContent: output,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: `list_assets thất bại: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );
}
