#!/usr/bin/env bun

import { access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDemoEnv } from './env'

const demoDir = path.dirname(fileURLToPath(import.meta.url))
const repoDir = path.resolve(demoDir, '../..')
const serverPath = path.join(repoDir, 'packages', 'server', 'index.ts')
const uiDir = path.join(repoDir, 'apps', 'vision-ui', 'dist')
const uiPath = path.join(uiDir, 'index.html')
await loadDemoEnv(repoDir, demoDir)
const port = process.env.MCP_HTTP_PORT ?? '18082'

try {
  await access(serverPath)
  await access(uiPath)
} catch (error) {
  console.error(
    `Thiếu server hoặc build artifact: ${error instanceof Error ? error.message : String(error)}. Chạy "bun run demo:ui:build" trước.`,
  )
  process.exit(1)
}

const child = spawn(process.execPath, [serverPath], {
  cwd: repoDir,
  env: {
    ...process.env,
    MCP_TRANSPORT: 'streamable-http',
    MCP_HTTP_HOST: process.env.MCP_HTTP_HOST ?? '127.0.0.1',
    MCP_HTTP_PORT: port,
    VISION_UI_DIR: uiDir,
    DATA_DIR: process.env.DATA_DIR ?? path.join(demoDir, 'data'),
  },
  stdio: 'inherit',
})

console.log(`\nVision MCP App: http://127.0.0.1:${port}/`)
console.log('Nhấn Ctrl+C để dừng server.\n')

const stop = () => {
  if (!child.killed) child.kill()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0)
})
