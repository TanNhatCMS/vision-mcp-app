import type { AnalysisObject, AnalysisResult, AnalysisTask } from '@aot-vision/shared/schemas/analysis'
import type { AssetListItem } from '../lib/bridge'

export type BoundingBox = NonNullable<AnalysisObject['bbox']>

export interface CropRelative {
  x: number
  y: number
  width: number
  height: number
}

export interface LocalAnnotation {
  id: number | string
  box: BoundingBox | null
  text: string
}

export interface ConnectionBarProps {
  url: string
  token: string
  connected: boolean | null
  error: string | null
  onUrlChange: (value: string) => void
  onTokenChange: (value: string) => void
  onConnect: () => void
}

export type UploadImageArgs = { image_base64: string; filename: string } | { image_path: string }

export interface UploadPanelProps {
  connected: boolean
  onUpload: (args: UploadImageArgs) => Promise<boolean>
}

export interface AssetStripProps {
  assets: AssetListItem[]
  activeId: string | null
  connected: boolean
  onSelect: (id: string) => void
  onRefresh: () => void
}

export interface ImageViewProps {
  imageUrl: string | null
  objects: AnalysisObject[]
  highlightLabel: string | null
  onHighlight: (label: string | null) => void
  cropMode: boolean
  onCrop: (relative: CropRelative) => void
  annotations: LocalAnnotation[]
}

export interface AssetPanelProps extends ImageViewProps {
  asset: AssetListItem | null
  loading: boolean
  canEdit: boolean
  running: boolean
  onToggleCrop: () => void
  onSaveNote: (text: string) => Promise<boolean>
  onDelete: () => void
}

export interface ResultPanelProps {
  result: AnalysisResult | null
  highlight: string | null
  onHighlight: (label: string | null) => void
}

export interface TaskBarProps {
  activeTask: AnalysisTask
  assets: AssetListItem[]
  activeId: string | null
  compareId: string | null
  question: string
  connected: boolean
  runningTask: AnalysisTask | 'crop' | null
  elapsed: number
  result: AnalysisResult | null
  copied: boolean
  onTaskChange: (task: AnalysisTask) => void
  onCompareChange: (id: string | null) => void
  onQuestionChange: (value: string) => void
  onRun: () => void
  onSend: () => void
}
