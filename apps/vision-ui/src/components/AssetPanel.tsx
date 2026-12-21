import { useState } from 'react'
import type { AssetPanelProps } from '../types/ui'
import { ImageView } from './ImageView'

export function AssetPanel({
  asset,
  loading,
  canEdit,
  running,
  onToggleCrop,
  onSaveNote,
  onDelete,
  ...image
}: AssetPanelProps) {
  const [noteText, setNoteText] = useState('')
  const notes = image.annotations.filter((annotation) => !annotation.box)

  async function saveNote() {
    if (await onSaveNote(noteText.trim())) setNoteText('')
  }

  return (
    <div className="left">
      <ImageView {...image} />
      {loading && <p className="hint">Đang tải ảnh…</p>}
      {asset && (
        <p className="meta-line">
          {asset.asset_id} · {asset.width}x{asset.height} · {asset.mime_type}
          {asset.parent_asset_id ? ` · crop của ${asset.parent_asset_id}` : ''}
        </p>
      )}
      <div className="asset-actions">
        <button onClick={onToggleCrop} disabled={!canEdit || running}>
          {image.cropMode ? '✕ Hủy crop' : '✂ Crop (kéo vùng trên ảnh)'}
        </button>
        <input
          value={noteText}
          onChange={(event) => setNoteText(event.target.value)}
          placeholder="Ghi chú cho ảnh…"
          disabled={!canEdit}
        />
        <button onClick={saveNote} disabled={!canEdit || !noteText.trim()}>
          Lưu ghi chú
        </button>
        <button onClick={onDelete} disabled={!canEdit || running} className="danger">
          Xóa asset
        </button>
      </div>
      {notes.length > 0 && (
        <ul className="notes">
          {notes.map((note) => (
            <li key={note.id}>✎ {note.text}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
