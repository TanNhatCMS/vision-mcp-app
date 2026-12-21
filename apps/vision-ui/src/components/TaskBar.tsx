import type { AnalysisTask } from '@aot-vision/shared/schemas/analysis'
import type { TaskBarProps } from '../types/ui'

const TASKS: { id: AnalysisTask; label: string }[] = [
  { id: 'inspect', label: 'Describe' },
  { id: 'ocr', label: 'OCR' },
  { id: 'detect', label: 'Detect' },
  { id: 'compare', label: 'Compare' },
  { id: 'ask', label: 'Ask' },
]

export function TaskBar(props: TaskBarProps) {
  const otherAssets = props.assets.filter((asset) => asset.asset_id !== props.activeId)
  const taskDisabled = !props.connected || !props.activeId || !!props.runningTask

  return (
    <section className="taskbar">
      <div className="tasks">
        {TASKS.map((task) => (
          <button
            key={task.id}
            className={props.activeTask === task.id ? 'active' : ''}
            onClick={() => props.onTaskChange(task.id)}
            disabled={taskDisabled}
          >
            {task.label}
          </button>
        ))}
      </div>
      {props.activeTask === 'compare' && (
        <label className="compare-pick">
          Ảnh thứ 2
          <select
            value={props.compareId ?? ''}
            onChange={(event) => props.onCompareChange(event.target.value || null)}
            disabled={!props.connected}
          >
            <option value="">(mới nhất khác ảnh hiện tại)</option>
            {otherAssets.map((asset) => (
              <option key={asset.asset_id} value={asset.asset_id}>
                {asset.asset_id} ({asset.width}x{asset.height})
              </option>
            ))}
          </select>
        </label>
      )}
      {props.activeTask === 'ask' && (
        <input
          className="question"
          value={props.question}
          onChange={(event) => props.onQuestionChange(event.target.value)}
          placeholder="Câu hỏi về ảnh…"
          disabled={taskDisabled}
        />
      )}
      <button className="run" onClick={props.onRun} disabled={taskDisabled}>
        {props.runningTask ? `Đang chạy ${props.runningTask}… ${props.elapsed}s` : 'Run'}
      </button>
      <button onClick={props.onSend} disabled={!props.result} title="Copy payload gọn vào clipboard">
        {props.copied ? '✓ Đã copy payload' : 'Send result to model (copy)'}
      </button>
      {props.runningTask && <span className="hint">VLM đang xử lý; không bấm Run chồng.</span>}
    </section>
  )
}
