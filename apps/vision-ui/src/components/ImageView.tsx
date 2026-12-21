// ImageView.tsx — hiển thị ảnh + overlay bbox + kéo vùng crop + annotation.
// Bbox contract 0–1 (nhân với kích thước hiển thị). Box null → chỉ liệt kê
// tên, không vẽ. Kéo vùng: pointer events trên khung ảnh, tính tọa độ tương
// đối 0–1 rồi trả về cho App gọi create_crop.
import { useRef, useState } from "react";
import type { AnalysisObject } from "../../../../packages/shared/schemas/analysis.js";

export interface CropRelative {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LocalAnnotation {
  id: number | string;
  box: [number, number, number, number] | null;
  text: string;
}

interface ImageViewProps {
  imageUrl: string | null;
  objects: AnalysisObject[];
  highlightLabel: string | null;
  onHighlight: (label: string | null) => void;
  cropMode: boolean;
  onCrop: (rel: CropRelative) => void;
  annotations: LocalAnnotation[];
}

export function ImageView({
  imageUrl,
  objects,
  highlightLabel,
  onHighlight,
  cropMode,
  onCrop,
  annotations,
}: ImageViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  function toRelative(e: React.PointerEvent): { x: number; y: number } {
    const el = boxRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  }

  function onPointerDown(e: React.PointerEvent) {
    if (!cropMode || !imageUrl) return;
    const p = toRelative(e);
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!drag) return;
    const p = toRelative(e);
    setDrag({ ...drag, x1: p.x, y1: p.y });
  }

  function onPointerUp() {
    if (!drag) return;
    const x = Math.min(drag.x0, drag.x1);
    const y = Math.min(drag.y0, drag.y1);
    const w = Math.abs(drag.x1 - drag.x0);
    const h = Math.abs(drag.y1 - drag.y0);
    setDrag(null);
    if (w > 0.02 && h > 0.02) onCrop({ x, y, width: w, height: h });
  }

  const dragStyle =
    drag != null
      ? {
          left: `${Math.min(drag.x0, drag.x1) * 100}%`,
          top: `${Math.min(drag.y0, drag.y1) * 100}%`,
          width: `${Math.abs(drag.x1 - drag.x0) * 100}%`,
          height: `${Math.abs(drag.y1 - drag.y0) * 100}%`,
        }
      : undefined;

  return (
    <div
      ref={boxRef}
      className={`image-view${cropMode ? " crop-mode" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {imageUrl ? (
        <img src={imageUrl} alt="ảnh đang phân tích" draggable={false} />
      ) : (
        <div className="image-empty">Chưa có ảnh — upload, paste (Ctrl+V) hoặc chọn từ workspace.</div>
      )}
      {objects.map((o, i) =>
        o.bbox ? (
          <div
            key={`${o.label}-${i}`}
            className={`bbox${highlightLabel === o.label ? " highlight" : ""}`}
            style={{
              left: `${o.bbox[0] * 100}%`,
              top: `${o.bbox[1] * 100}%`,
              width: `${(o.bbox[2] - o.bbox[0]) * 100}%`,
              height: `${(o.bbox[3] - o.bbox[1]) * 100}%`,
            }}
            title={o.label}
            onClick={() => onHighlight(highlightLabel === o.label ? null : o.label)}
          >
            <span>{o.label}</span>
          </div>
        ) : null,
      )}
      {annotations.map((a) =>
        a.box ? (
          <div
            key={a.id}
            className="bbox annotation"
            style={{
              left: `${a.box[0] * 100}%`,
              top: `${a.box[1] * 100}%`,
              width: `${(a.box[2] - a.box[0]) * 100}%`,
              height: `${(a.box[3] - a.box[1]) * 100}%`,
            }}
            title={a.text}
          >
            <span>{a.text}</span>
          </div>
        ) : null,
      )}
      {dragStyle ? <div className="bbox crop-draft" style={dragStyle} /> : null}
      {cropMode && imageUrl ? <div className="crop-hint">Kéo vùng trên ảnh để crop</div> : null}
    </div>
  );
}
