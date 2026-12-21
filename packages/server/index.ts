#!/usr/bin/env bun

import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { buildService } from './build-service'
import { loadConfigFromProcess, type VlmVisionConfig } from './config'
import { runHttp } from './http'
import { createServer, SERVER_VERSION } from './mcp-server'

export { SERVER_VERSION }

async function runStdio(config: VlmVisionConfig): Promise<void> {
  const server = createServer(await buildService(config))
  await server.connect(new StdioServerTransport())
  console.error(`AOT Vision ${SERVER_VERSION} chạy qua stdio (VLM ${config.vlmBaseUrl})`)
}

async function main(): Promise<void> {
  let config: VlmVisionConfig
  try {
    config = loadConfigFromProcess()
  } catch (err) {
    console.error(`AOT Vision: lỗi cấu hình: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
  if (config.mcpTransport === 'streamable-http') {
    await runHttp(config)
  } else {
    await runStdio(config)
  }
}

main().catch((err) => {
  console.error(`AOT Vision: lỗi khởi động: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
