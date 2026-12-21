import { useEffect, useRef, useState } from 'react'
import type { AnalysisResult, AnalysisTask } from '@aot-vision/shared/schemas/analysis'
import { buildModelPayload, type AssetListItem, type McpHttpClient } from '../lib/bridge'

interface RunningTask {
  task: AnalysisTask | 'crop'
  startedAt: number
}

interface AnalysisOptions {
  client: McpHttpClient | null
  activeId: string | null
  assets: AssetListItem[]
  onError: (error: string | null) => void
}

export function useAnalysis({ client, activeId, assets, onError }: AnalysisOptions) {
  const [results, setResults] = useState<Record<string, Partial<Record<AnalysisTask, AnalysisResult>>>>({})
  const [task, setTask] = useState<AnalysisTask>('inspect')
  const [question, setQuestion] = useState('')
  const [compareId, setCompareId] = useState<string | null>(null)
  const [running, setRunning] = useState<RunningTask | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [copied, setCopied] = useState(false)
  const runningRef = useRef(false)
  const copyTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const result = activeId ? (results[activeId]?.[task] ?? null) : null

  useEffect(() => {
    if (!running) return
    const interval = setInterval(() => setElapsed(Math.floor((Date.now() - running.startedAt) / 1000)), 500)
    return () => clearInterval(interval)
  }, [running])

  useEffect(() => () => clearTimeout(copyTimeout.current), [])

  async function runOperation<T>(task: RunningTask['task'], operation: () => Promise<T>, errorLabel: string) {
    if (runningRef.current) return
    runningRef.current = true
    onError(null)
    setRunning({ task, startedAt: Date.now() })
    setElapsed(0)
    try {
      return await operation()
    } catch (error) {
      onError(`${errorLabel}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      runningRef.current = false
      setRunning(null)
    }
  }

  async function runTask(task: AnalysisTask, targetId = activeId) {
    if (!client || !targetId || runningRef.current) return

    const baseArgs = { asset_id: targetId, max_tokens: 512 }
    let args: Record<string, unknown> = baseArgs
    if (task === 'ask') {
      const prompt = question.trim()
      if (!prompt) {
        onError('hãy nhập câu hỏi trước khi chạy Ask.')
        return
      }
      args = { ...baseArgs, question: prompt }
    } else if (task === 'compare') {
      const secondId = compareId ?? assets.find((asset) => asset.asset_id !== targetId)?.asset_id
      if (!secondId) {
        onError('Compare cần 2 ảnh — upload thêm 1 ảnh hoặc chọn ảnh thứ 2.')
        return
      }
      args = { image1_asset_id: targetId, image2_asset_id: secondId, max_tokens: 768 }
    }

    await runOperation(
      task,
      async () => {
        const tool = `vision_${task}`
        const response = await client.callTool(tool, args)
        if (response.isError) {
          const message = (response.content ?? []).map((item) => item.text ?? '').join('\n')
          throw new Error(message || `${tool} thất bại`)
        }
        const result = response.structuredContent as AnalysisResult | undefined
        if (!result) throw new Error('tool không trả kết quả')
        setResults((previous) => ({ ...previous, [targetId]: { ...previous[targetId], [task]: result } }))
        setTask(task)
      },
      `chạy ${task} thất bại`,
    )
  }

  function removeResults(assetId: string) {
    setResults((previous) => {
      const next = { ...previous }
      delete next[assetId]
      return next
    })
  }

  async function sendToModel() {
    if (!result || !client) return
    try {
      await client.updateModelContext(buildModelPayload(result))
      setCopied(true)
      clearTimeout(copyTimeout.current)
      copyTimeout.current = setTimeout(() => setCopied(false), 2500)
    } catch {
      onError('không copy được vào clipboard — trình duyệt chặn (cần HTTPS hoặc localhost).')
    }
  }

  return {
    task,
    setTask,
    question,
    setQuestion,
    compareId,
    setCompareId,
    running,
    elapsed,
    copied,
    result,
    runOperation,
    runTask,
    removeResults,
    sendToModel,
  }
}
