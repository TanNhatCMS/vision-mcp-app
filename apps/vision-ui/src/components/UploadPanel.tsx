import { useCallback, useEffect, useRef, useState } from 'react'
import type { UploadPanelProps } from '../types/ui'

export function UploadPanel({ connected, onUpload }: UploadPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [serverPath, setServerPath] = useState('')

  const acceptFile = useCallback(
    (file?: File) => {
      if (!file) return
      void file
        .arrayBuffer()
        .then(async (buffer) => {
          const bytes = new Uint8Array(buffer)
          let binary = ''
          const chunkSize = 0x8000
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
          }
          await onUpload({ image_base64: btoa(binary), filename: file.name })
        })
        .catch(() => undefined)
    },
    [onUpload],
  )

  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const file = Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith('image/'))
      if (!file) return
      event.preventDefault()
      acceptFile(file)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [acceptFile])

  async function uploadFromPath() {
    if (await onUpload({ image_path: serverPath.trim() })) setServerPath('')
  }

  return (
    <section
      className="upload-row"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        acceptFile(Array.from(event.dataTransfer.files).find((file) => file.type.startsWith('image/')))
      }}
    >
      <button onClick={() => fileInputRef.current?.click()} disabled={!connected}>
        Upload ảnh
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(event) => {
          acceptFile(event.target.files?.[0])
          event.target.value = ''
        }}
      />
      <span className="hint">Kéo-thả ảnh vào đây, hoặc paste (Ctrl+V).</span>
      <label className="path-input">
        Đường dẫn trên server
        <input
          value={serverPath}
          onChange={(event) => setServerPath(event.target.value)}
          placeholder="/đường/dẫn/ảnh.png"
          disabled={!connected}
        />
        <button onClick={uploadFromPath} disabled={!connected || !serverPath.trim()}>
          Ingest
        </button>
      </label>
    </section>
  )
}
