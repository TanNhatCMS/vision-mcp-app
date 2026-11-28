// db.ts — SQLite cho metadata asset + annotations + cache phân tích
// (ke-hoach-app.md §3.3, thay cache in-memory src/cache.ts).
// Dùng node:sqlite (Node 22.5+, flex chạy Node 26.12.1) — không cài thêm dep.
// File: DATA_DIR/vision.db. Migration 001_init.sql chạy lúc mở (idempotent).

import { DatabaseSync } from "node:sqlite";

export interface AssetRow {
  asset_id: string;
  sha256: string;
  mime_type: string;
  width: number;
  height: number;
  bytes: number;
  path: string;
  thumb_path: string;
  origin: string;
  parent_asset_id: string | null;
  created_at: string;
}

export interface AnnotationRow {
  id: number;
  asset_id: string;
  kind: string;
  box_json: string | null;
  text: string;
  created_at: string;
}

export interface CacheParts {
  imageSha256: string;
  cropKey: string;
  task: string;
  promptHash: string;
  modelVersion: string;
}

const MIGRATION_001 = `
CREATE TABLE IF NOT EXISTS _migrations (version TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS assets (
  asset_id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  path TEXT NOT NULL,
  thumb_path TEXT NOT NULL,
  origin TEXT NOT NULL,
  parent_asset_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_sha256 ON assets (sha256);
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  box_json TEXT,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_annotations_asset ON annotations (asset_id);
CREATE TABLE IF NOT EXISTS analysis_cache (
  cache_key TEXT PRIMARY KEY,
  image_sha256 TEXT NOT NULL,
  crop_key TEXT NOT NULL,
  task TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  model_version TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cache_sha256 ON analysis_cache (image_sha256);
INSERT OR IGNORE INTO _migrations (version) VALUES ('001');
`;

export class VisionDb {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(MIGRATION_001);
  }

  static open(path: string): VisionDb {
    return new VisionDb(new DatabaseSync(path));
  }

  close(): void {
    this.db.close();
  }

  // ---- assets ----

  insertAsset(row: AssetRow): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO assets
         (asset_id, sha256, mime_type, width, height, bytes, path, thumb_path, origin, parent_asset_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.asset_id,
        row.sha256,
        row.mime_type,
        row.width,
        row.height,
        row.bytes,
        row.path,
        row.thumb_path,
        row.origin,
        row.parent_asset_id,
        row.created_at,
      );
  }

  getAsset(assetId: string): AssetRow | undefined {
    return this.db.prepare(`SELECT * FROM assets WHERE asset_id = ?`).get(assetId) as
      | AssetRow
      | undefined;
  }

  getAssetBySha256(sha256: string): AssetRow | undefined {
    return this.db.prepare(`SELECT * FROM assets WHERE sha256 = ? LIMIT 1`).get(sha256) as
      | AssetRow
      | undefined;
  }

  listAssets(limit: number): AssetRow[] {
    return this.db
      .prepare(`SELECT * FROM assets ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(limit) as unknown as AssetRow[];
  }

  deleteAsset(assetId: string): boolean {
    const r = this.db.prepare(`DELETE FROM assets WHERE asset_id = ?`).run(assetId);
    return r.changes > 0;
  }

  // ---- annotations ----

  insertAnnotation(assetId: string, kind: string, boxJson: string | null, text: string): number {
    const r = this.db
      .prepare(
        `INSERT INTO annotations (asset_id, kind, box_json, text, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(assetId, kind, boxJson, text, new Date().toISOString());
    return Number(r.lastInsertRowid);
  }

  listAnnotations(assetId: string): AnnotationRow[] {
    return this.db
      .prepare(`SELECT * FROM annotations WHERE asset_id = ? ORDER BY id ASC`)
      .all(assetId) as unknown as AnnotationRow[];
  }

  deleteAnnotationsForAsset(assetId: string): void {
    this.db.prepare(`DELETE FROM annotations WHERE asset_id = ?`).run(assetId);
  }

  // ---- analysis_cache ----

  getCache(cacheKey: string): string | undefined {
    const row = this.db.prepare(`SELECT result_json FROM analysis_cache WHERE cache_key = ?`).get(
      cacheKey,
    ) as { result_json: string } | undefined;
    return row?.result_json;
  }

  setCache(cacheKey: string, parts: CacheParts, resultJson: string, maxEntries: number): void {
    if (maxEntries <= 0) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO analysis_cache
         (cache_key, image_sha256, crop_key, task, prompt_hash, model_version, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cacheKey,
        parts.imageSha256,
        parts.cropKey,
        parts.task,
        parts.promptHash,
        parts.modelVersion,
        resultJson,
        new Date().toISOString(),
      );
    // Đuổi hàng cũ nhất (FIFO theo rowid) khi vượt giới hạn.
    this.db
      .prepare(
        `DELETE FROM analysis_cache WHERE cache_key NOT IN
         (SELECT cache_key FROM analysis_cache ORDER BY rowid DESC LIMIT ?)`,
      )
      .run(maxEntries);
  }

  deleteCacheBySha256(sha256: string): void {
    this.db.prepare(`DELETE FROM analysis_cache WHERE image_sha256 LIKE ?`).run(`%${sha256}%`);
  }

  cacheSize(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM analysis_cache`).get() as { n: number };
    return row.n;
  }
}

// CacheStore — lớp cache cho VisionService, interface giống LruCache.get/set
// cũ để ít đụng code gọi (ke-hoach-app.md §3.3). Lưu result JSON + từng
// thành phần của key thành cột riêng để tra cứu/invalidate đúng.
export class CacheStore {
  constructor(
    private readonly db: VisionDb,
    private readonly maxEntries: number,
  ) {}

  get enabled(): boolean {
    return this.maxEntries > 0;
  }

  get size(): number {
    return this.db.cacheSize();
  }

  get<T>(key: string): T | undefined {
    if (!this.enabled) return undefined;
    const raw = this.db.getCache(key);
    if (raw === undefined) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }

  set<T>(key: string, value: T, parts: CacheParts): void {
    if (!this.enabled) return;
    this.db.setCache(key, parts, JSON.stringify(value), this.maxEntries);
  }

  deleteBySha256(sha256: string): void {
    this.db.deleteCacheBySha256(sha256);
  }
}
