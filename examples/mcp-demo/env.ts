import { readFile } from 'node:fs/promises'
import path from 'node:path'

function parseDotEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    } else {
      value = value.replace(/\s+#.*$/, '')
    }
    values[match[1]] = value
  }
  return values
}

export async function loadDemoEnv(repoDir: string, demoDir: string): Promise<void> {
  for (const file of [path.join(repoDir, '.env'), path.join(demoDir, '.env')]) {
    try {
      const values = parseDotEnv(await readFile(file, 'utf8'))
      for (const [key, value] of Object.entries(values)) {
        if (process.env[key] === undefined) process.env[key] = value
      }
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
    }
  }
}
