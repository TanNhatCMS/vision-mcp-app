import { useCallback, useState } from 'react'
import { AssetPanel } from './components/AssetPanel'
import { AssetStrip } from './components/AssetStrip'
import { ConnectionBar } from './components/ConnectionBar'
import { ResultPanel } from './components/ResultPanel'
import { TaskBar } from './components/TaskBar'
import { UploadPanel } from './components/UploadPanel'
import { useAnalysis } from './hooks/useAnalysis'
import { useAnnotations } from './hooks/useAnnotations'
import { useWorkspace } from './hooks/useWorkspace'
import type { CropRelative } from './types/ui'

export function App() {
  const [error, setError] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [cropMode, setCropMode] = useState(false)
  const clearHighlight = useCallback(() => setHighlight(null), [])

  const workspace = useWorkspace(setError, clearHighlight)
  const { client, activeId, assets } = workspace
  const analysis = useAnalysis({ client, activeId, assets, onError: setError })
  const { annotations, saveAnnotation, removeAnnotations } = useAnnotations(client, activeId, setError)
  const { result, running } = analysis
  const activeAsset = assets.find((asset) => asset.asset_id === activeId) ?? null
  const detectedObjects = result?.task === 'detect' ? result.objects : []

  async function cropImage(relative: CropRelative) {
    if (!client || !activeId) return
    const cropId = await analysis.runOperation(
      'crop',
      () => workspace.createCrop(relative, () => setCropMode(false)),
      'crop thất bại',
    )
    if (cropId) await analysis.runTask('inspect', cropId)
  }

  function deleteAsset() {
    if (running) return
    void workspace.deleteActiveAsset((id) => {
      analysis.removeResults(id)
      removeAnnotations(id)
    })
  }

  return (
    <div className="app">
      <ConnectionBar
        url={workspace.url}
        token={workspace.token}
        connected={workspace.connected}
        error={workspace.connectError}
        onUrlChange={workspace.setUrl}
        onTokenChange={workspace.setToken}
        onConnect={workspace.reconnect}
      />
      {error && (
        <div className="error-banner">
          {error} <button onClick={() => setError(null)}>✕</button>
        </div>
      )}

      <UploadPanel connected={!!client} onUpload={workspace.uploadAsset} />
      <AssetStrip
        assets={assets}
        activeId={activeId}
        connected={!!client}
        onSelect={workspace.selectAsset}
        onRefresh={workspace.refreshAssets}
      />
      <main>
        <AssetPanel
          asset={activeAsset}
          loading={workspace.imageLoading}
          canEdit={!!client && !!activeId}
          running={!!running}
          imageUrl={workspace.imageUrl}
          objects={result?.objects ?? []}
          highlightLabel={highlight}
          onHighlight={setHighlight}
          cropMode={cropMode}
          onCrop={cropImage}
          onToggleCrop={() => setCropMode((enabled) => !enabled)}
          annotations={annotations}
          onSaveNote={(text) => saveAnnotation(text, null)}
          onDelete={deleteAsset}
        />

        <div className="right">
          <ResultPanel result={result} highlight={highlight} onHighlight={setHighlight} />
          {detectedObjects.length > 0 && (
            <div className="save-box-row">
              <span>Lưu box làm annotation:</span>
              {detectedObjects
                .filter((object) => object.bbox !== null)
                .slice(0, 5)
                .map(({ label, bbox }, index) => (
                  <button key={index} onClick={() => saveAnnotation(label, bbox)}>
                    {label}
                  </button>
                ))}
            </div>
          )}
        </div>
      </main>

      <TaskBar
        activeTask={analysis.task}
        assets={assets}
        activeId={activeId}
        compareId={analysis.compareId}
        question={analysis.question}
        connected={!!client}
        runningTask={running?.task ?? null}
        elapsed={analysis.elapsed}
        result={result}
        copied={analysis.copied}
        onTaskChange={analysis.setTask}
        onCompareChange={analysis.setCompareId}
        onQuestionChange={analysis.setQuestion}
        onRun={() => void analysis.runTask(analysis.task)}
        onSend={analysis.sendToModel}
      />

      <footer>
        <p>
          Web UI độc lập — gọi thẳng MCP server qua streamable-http (không cần host MCP Apps). "Send result to
          model" chỉ copy payload gọn vào clipboard (không base64) để dán vào chat; model không nhận ảnh trực
          tiếp từ UI này.
        </p>
      </footer>
    </div>
  )
}
