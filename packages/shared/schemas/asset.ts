// shared/schemas/asset.ts — contract asset (ke-hoach-app.md §3.3).
// Single source of truth cho AssetRef: server và web UI cùng import.
// asset_id dạng img_<12 ký tự base32 của sha256> — ngắn, đọc được, không đụng.
import { z } from "zod";

export const assetRefSchema = z.object({
  asset_id: z.string().describe("ID asset, dạng img_<12 ký tự base32 của sha256>."),
  width: z.number().int().describe("Chiều rộng ảnh gốc (px)."),
  height: z.number().int().describe("Chiều cao ảnh gốc (px)."),
  sha256: z.string().describe("SHA-256 hex của byte ảnh gốc đã lưu."),
  mime_type: z.string().describe("MIME của ảnh gốc (image/png | image/jpeg | image/webp)."),
});

export type AssetRef = z.infer<typeof assetRefSchema>;
