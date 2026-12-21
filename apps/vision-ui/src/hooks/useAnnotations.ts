import { useState } from 'react'
import type { McpHttpClient } from '../lib/bridge'
import type { LocalAnnotation } from '../types/ui'

export function useAnnotations(
  client: McpHttpClient | null,
  activeId: string | null,
  onError: (error: string) => void,
) {
  const [annotations, setAnnotations] = useState<Record<string, LocalAnnotation[]>>({})

  async function saveAnnotation(text: string, box: LocalAnnotation['box']) {
    if (!client || !activeId) return false

    const args = box
      ? {
          asset_id: activeId,
          kind: 'box',
          text,
          box: {
            x_min: Math.round(box[0] * 1000),
            y_min: Math.round(box[1] * 1000),
            x_max: Math.round(box[2] * 1000),
            y_max: Math.round(box[3] * 1000),
          },
        }
      : { asset_id: activeId, kind: 'note', text }

    try {
      const response = await client.callTool('save_annotation', args)
      const id = (response.structuredContent as { annotation_id?: number } | undefined)?.annotation_id
      if (response.isError || id === undefined) return false
      setAnnotations((previous) => ({
        ...previous,
        [activeId]: [...(previous[activeId] ?? []), { id, box, text }],
      }))
      return true
    } catch (error) {
      const label = box ? 'lưu annotation thất bại' : 'lưu ghi chú thất bại'
      onError(`${label}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  function removeAnnotations(assetId: string) {
    setAnnotations((previous) => {
      const next = { ...previous }
      delete next[assetId]
      return next
    })
  }

  return { annotations: activeId ? (annotations[activeId] ?? []) : [], saveAnnotation, removeAnnotations }
}
