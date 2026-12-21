import { promises as fs } from 'node:fs'
import path from 'node:path'
import { AssetStore } from './assets'
import type { VlmVisionConfig } from './config'
import { CacheStore, VisionDb } from './db'
import { VisionService } from './vision'
import { VlmClient, VlmQueue } from './vlm-client'

export async function buildService(config: VlmVisionConfig): Promise<VisionService> {
  await fs.mkdir(config.dataDir, { recursive: true })
  const db = VisionDb.open(path.join(config.dataDir, 'vision.db'))
  const cache = new CacheStore(db, config.vlmCacheMaxEntries)
  const assets = new AssetStore(db, config.assetDir, config.vlmMaxImageBytes)
  await assets.init()
  const vlm = new VlmClient({
    provider: config.vlmProvider,
    baseUrl: config.vlmBaseUrl,
    model: config.vlmModel,
    apiKey: config.vlmApiKey,
    timeoutMs: config.vlmTimeoutMs,
  })
  return new VisionService({
    vlm,
    queue: new VlmQueue(config.vlmQueueMax),
    imageDeps: {
      maxBytes: config.vlmMaxImageBytes,
      maxLongEdge: config.vlmMaxLongEdge,
      fetchTimeoutMs: config.vlmFetchTimeoutMs,
      allowPrivateUrls: config.allowPrivateImageUrl,
    },
    cache,
    assets,
    compareLongEdge: config.vlmCompareLongEdge,
  })
}
