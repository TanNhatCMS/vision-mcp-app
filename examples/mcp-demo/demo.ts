#!/usr/bin/env bun

import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { loadDemoEnv } from './env'

const demoDir = path.dirname(fileURLToPath(import.meta.url))
const repoDir = path.resolve(demoDir, '../..')
const serverPath = path.join(repoDir, 'packages', 'server', 'index.ts')
await loadDemoEnv(repoDir, demoDir)
const imagePath = path.resolve(process.argv[2] ?? path.join(repoDir, 'tests', 'fixtures', 'cat.jpg'))
const timeoutMs = Number(process.env.DEMO_TIMEOUT_MS ?? 120_000)

try {
  await access(serverPath)
  await access(imagePath)
} catch (error) {
  console.error(`Không tìm thấy server hoặc ảnh: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

class McpStdioClient {
  #nextId = 1
  #pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: Timer }
  >()
  #buffer = ''
  child: ChildProcessByStdio<Writable, Readable, null>

  constructor() {
    this.child = spawn(process.execPath, [serverPath], {
      cwd: repoDir,
      env: {
        ...process.env,
        MCP_TRANSPORT: 'stdio',
        DATA_DIR: process.env.DATA_DIR ?? path.join(demoDir, 'data'),
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => this.#onData(chunk))
    this.child.on('exit', (code, signal) => {
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error(`MCP server dừng (code=${code}, signal=${signal ?? 'none'})`))
      }
      this.#pending.clear()
    })
  }

  #onData(chunk: string) {
    this.#buffer += chunk
    while (true) {
      const newline = this.#buffer.indexOf('\n')
      if (newline < 0) return
      const line = this.#buffer.slice(0, newline).trim()
      this.#buffer = this.#buffer.slice(newline + 1)
      if (!line) continue
      let message: { id?: number; error?: { code: number; message: string }; result?: unknown }
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message.id === undefined) continue
      const pending = this.#pending.get(message.id)
      if (!pending) continue
      this.#pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) {
        pending.reject(new Error(`JSON-RPC ${message.error.code}: ${message.error.message}`))
      } else {
        pending.resolve(message.result)
      }
    }
  }

  call<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`Timeout ${timeoutMs}ms khi gọi ${method}`))
      }, timeoutMs)
      this.#pending.set(id, { resolve: (value) => resolve(value as T), reject, timer })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  notify(method: string, params: unknown): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  close() {
    this.child.kill()
  }
}

const client = new McpStdioClient()
try {
  await client.call('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'vision-mcp-demo', version: '1.0.0' },
  })
  client.notify('notifications/initialized', {})

  const listed = await client.call<{ tools?: Array<{ name: string }> }>('tools/list', {})
  const toolNames = (listed.tools ?? []).map((tool) => tool.name)
  console.log(`MCP tools (${toolNames.length}): ${toolNames.join(', ')}`)

  const result = await client.call<{
    isError?: boolean
    content?: Array<{ text?: string }>
    structuredContent?: unknown
  }>('tools/call', {
    name: 'vision_inspect',
    arguments: { image_path: imagePath },
  })
  if (result.isError) {
    throw new Error((result.content ?? []).map((item) => item.text ?? '').join('\n'))
  }
  console.log(`\nẢnh: ${imagePath}`)
  console.log(JSON.stringify(result.structuredContent ?? result, null, 2))
} catch (error) {
  console.error(`Demo thất bại: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  client.close()
}
