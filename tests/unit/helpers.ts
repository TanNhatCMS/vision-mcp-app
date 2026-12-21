// helpers.ts — dựng VisionService test với SQLite :memory: + AssetStore
// trong thư mục tạm (không đụng DATA_DIR thật).
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { VisionDb, CacheStore } from '../../packages/server/db.ts'
import { AssetStore } from '../../packages/server/assets.ts'
import { VlmClient, VlmQueue } from '../../packages/server/vlm-client.ts'
import { VisionService, type VisionServiceDeps } from '../../packages/server/vision.ts'
import type { ImageInputDeps } from '../../packages/server/image-input.ts'
import sharp from 'sharp'

export async function redPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 255, g: 0, b: 0 } },
  })
    .png()
    .toBuffer()
}

export interface TestService {
  service: VisionService
  db: VisionDb
  assets: AssetStore
  dir: string
}

export async function makeService(
  fetchImpl?: typeof fetch,
  opts: { cacheMaxEntries?: number; imageDeps?: Partial<ImageInputDeps> } = {},
): Promise<TestService> {
  const dir = await mkdtemp(path.join(tmpdir(), 'vlm-test-'))
  const db = VisionDb.open(':memory:')
  const cache = new CacheStore(db, opts.cacheMaxEntries ?? 10)
  const assets = new AssetStore(db, path.join(dir, 'assets'), 10_485_760)
  await assets.init()
  const imageDeps: ImageInputDeps = {
    maxBytes: 10_485_760,
    maxLongEdge: 1280,
    fetchTimeoutMs: 5000,
    allowPrivateUrls: false,
    ...opts.imageDeps,
  }
  const service = new VisionService({
    vlm: new VlmClient({ baseUrl: 'http://h:8080/v1', model: 'local-vlm', timeoutMs: 5000 }, fetchImpl),
    queue: new VlmQueue(5),
    imageDeps,
    cache,
    assets,
    compareLongEdge: 512,
  })
  return { service, db, assets, dir }
}

export type { VisionServiceDeps }
