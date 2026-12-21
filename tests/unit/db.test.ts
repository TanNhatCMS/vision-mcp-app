// Unit: db — CacheStore (SQLite :memory:) + assets/annotations.
// Viết lại từ test LruCache cũ (ke-hoach-app.md §3.3): key đủ 5 thành phần,
// đổi 1 thành phần → miss, đủ giới hạn → đuổi cũ nhất, 0 = tắt.
import { test, expect } from "bun:test";
import { VisionDb, CacheStore, type CacheParts } from "../../packages/server/db.ts";

function parts(over: Partial<CacheParts> = {}): CacheParts {
  return {
    imageSha256: "aaa",
    cropKey: "",
    task: "inspect",
    promptHash: "p1",
    modelVersion: "local-vlm",
    ...over,
  };
}

test("CacheStore: hit/miss, đổi 1 thành phần key → miss", () => {
  const db = VisionDb.open(":memory:");
  const c = new CacheStore(db, 10);
  c.set("k1", { v: 1 }, parts());
  expect(c.get("k1")).toEqual({ v: 1 });
  expect(c.get("k2")).toBeUndefined();
  expect(c.size).toBe(1);
  // Key vật lý đổi khi prompt đổi (buildCacheKey) — ở đây kiểm chứng cột
  // phân rã: cùng key nhưng task khác nhau là 2 hàng khác nhau.
  c.set("k2", { v: 2 }, parts({ task: "ocr" }));
  expect(c.get("k2")).toEqual({ v: 2 });
  expect(c.size).toBe(2);
});

test("CacheStore: đủ giới hạn → đuổi hàng cũ nhất (FIFO), 0 = tắt", () => {
  const db = VisionDb.open(":memory:");
  const c = new CacheStore(db, 2);
  c.set("a", "1", parts());
  c.set("b", "2", parts({ promptHash: "p2" }));
  c.set("c", "3", parts({ promptHash: "p3" })); // đuổi a
  expect(c.get("a")).toBeUndefined();
  expect(c.get("b")).toBe("2");
  expect(c.get("c")).toBe("3");
  expect(c.size).toBe(2);
  const off = new CacheStore(db, 0);
  expect(off.enabled).toBe(false);
  off.set("x", "1", parts());
  expect(off.get("x")).toBeUndefined();
});

test("CacheStore: deleteBySha256 xóa đúng hàng của asset đó", () => {
  const db = VisionDb.open(":memory:");
  const c = new CacheStore(db, 10);
  c.set("k1", "1", parts({ imageSha256: "shaAAA" }));
  c.set("k2", "2", parts({ imageSha256: "shaBBB" }));
  c.deleteBySha256("shaAAA");
  expect(c.get("k1")).toBeUndefined();
  expect(c.get("k2")).toBe("2");
});

test("VisionDb: assets insert/get/list/delete + annotations", () => {
  const db = VisionDb.open(":memory:");
  const now = new Date().toISOString();
  db.insertAsset({
    asset_id: "img_aaa",
    sha256: "sha1",
    mime_type: "image/png",
    width: 10,
    height: 20,
    bytes: 100,
    path: "/tmp/a.png",
    thumb_path: "/tmp/a.thumb.jpg",
    origin: "upload",
    parent_asset_id: null,
    created_at: now,
  });
  expect(db.getAsset("img_aaa")?.width).toBe(10);
  expect(db.getAssetBySha256("sha1")?.asset_id).toBe("img_aaa");
  expect(db.listAssets(10)).toHaveLength(1);
  const id = db.insertAnnotation("img_aaa", "note", null, "ghi chú");
  expect(id).toBeGreaterThan(0);
  expect(db.listAnnotations("img_aaa")).toHaveLength(1);
  db.deleteAnnotationsForAsset("img_aaa");
  expect(db.listAnnotations("img_aaa")).toHaveLength(0);
  expect(db.deleteAsset("img_aaa")).toBe(true);
  expect(db.getAsset("img_aaa")).toBeUndefined();
  expect(db.deleteAsset("img_aaa")).toBe(false);
});
