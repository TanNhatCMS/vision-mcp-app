// scripts/smoke.ts — smoke nhanh: server khởi động được, tools/list đủ 11 tool.
// Không cần VLM thật (chỉ list, không call). Env: VLM_BASE_URL (bắt buộc, có
// thể là URL chết — vd http://127.0.0.1:9/v1 — vì config yêu cầu phải có).
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 5 vision_* + 6 tool quản lý asset.
const EXPECTED = [
  'create_crop',
  'delete_asset',
  'get_thumbnail',
  'list_assets',
  'save_annotation',
  'upload_image',
  'vision_ask',
  'vision_compare',
  'vision_detect',
  'vision_inspect',
  'vision_ocr',
]

const child = spawn(process.execPath, [path.join(ROOT, 'packages', 'server', 'index.ts')], {
  env: { ...process.env, MCP_TRANSPORT: 'stdio' },
  stdio: ['pipe', 'pipe', 'pipe'],
})
const timer = setTimeout(() => {
  console.error('SMOKE FAIL: timeout chờ tools/list')
  child.kill('SIGTERM')
  process.exit(1)
}, 15000)

createInterface({ input: child.stdout }).on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === 2) {
    clearTimeout(timer)
    const tools = (msg.result?.tools ?? []) as Array<{ name: string }>
    const names = tools.map((tool) => tool.name).sort()
    const ok = JSON.stringify(names) === JSON.stringify(EXPECTED)
    console.log(ok ? `SMOKE OK: 11 tool (${names.join(', ')})` : `SMOKE FAIL: tools = ${names.join(', ')}`)
    child.kill('SIGTERM')
    process.exit(ok ? 0 : 1)
  }
})
child.stderr.on('data', (d) => process.stderr.write(d))

child.stdin.write(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'smoke', version: '0.1' },
    },
  }) + '\n',
)
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n')
