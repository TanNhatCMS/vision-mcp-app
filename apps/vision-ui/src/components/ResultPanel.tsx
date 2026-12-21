// ResultPanel.tsx — panel kết quả theo tab (ke-hoach-app.md §4.1/§4.3/§4.4).
// - Tab riêng: Summary / OCR / Objects / Confidence / Uncertainties.
// - §4.4a (bắt buộc): field rỗng (objects/observations rỗng dù summary có)
//   thì hiển thị summary + dòng ghi chú "chi tiết cấu trúc không có
//   (VLM trả JSON dở — xem summary)" thay vì panel trống.
// - §4.4b (bắt buộc): compare hiển thị observations + ocr_text CẠNH summary
//   (summary compare lẫn thuộc tính 2 ảnh — giới hạn model 3B) + cảnh báo.
// - §4.3: confidence hiển thị dạng text + chú thích "VLM tự báo", không
//   thanh đo/trust meter.
import { useState } from "react";
import type { AnalysisResult } from "../../../../packages/shared/schemas/analysis.js";

type Tab = "summary" | "ocr" | "objects" | "confidence" | "uncertainties";

const TABS: { id: Tab; label: string }[] = [
  { id: "summary", label: "Summary" },
  { id: "ocr", label: "OCR" },
  { id: "objects", label: "Objects" },
  { id: "confidence", label: "Confidence" },
  { id: "uncertainties", label: "Uncertainties" },
];

export function ResultPanel({
  result,
  highlight,
  onHighlight,
}: {
  result: AnalysisResult | null;
  highlight: string | null;
  onHighlight: (label: string | null) => void;
}) {
  const [tab, setTab] = useState<Tab>("summary");

  if (!result) {
    return (
      <div className="result-panel">
        <div className="result-empty">Chưa có kết quả — chọn tác vụ rồi bấm Run.</div>
      </div>
    );
  }

  const structuredMissing =
    result.objects.length === 0 && result.observations.length === 0 && result.ocr.text === "";

  return (
    <div className="result-panel">
      <div className="tabs">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={tab === t.id ? "active" : ""}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === "uncertainties" && result.uncertainties.length > 0
              ? ` (${result.uncertainties.length})`
              : ""}
            {t.id === "objects" && result.objects.length > 0 ? ` (${result.objects.length})` : ""}
          </button>
        ))}
      </div>

      {tab === "summary" && (
        <div className="tab-body">
          <p className="summary">{result.summary || "(VLM không trả summary)"}</p>
          {structuredMissing && (
            <p className="note warn">
              Chi tiết cấu trúc không có (VLM trả JSON dở — xem summary). Các field
              objects/observations/ocr đang trống dù summary có nội dung.
            </p>
          )}
          {result.task === "compare" && (
            <>
              <p className="note warn">
                Summary có thể gán nhầm thuộc tính giữa 2 ảnh (giới hạn model 3B) —
                đối chiếu observations/ocr_text bên dưới.
              </p>
              {result.observations.length > 0 && (
                <div>
                  <h4>Observations</h4>
                  <ul>
                    {result.observations.map((o, i) => (
                      <li key={i}>{o}</li>
                    ))}
                  </ul>
                </div>
              )}
              {result.ocr.text && (
                <div>
                  <h4>OCR</h4>
                  <pre>{result.ocr.text}</pre>
                </div>
              )}
            </>
          )}
          <p className="meta-line">
            task: {result.task} · model: {result.model} ·{" "}
            {result.cached ? "lấy từ cache (không gọi VLM)" : "vừa gọi VLM"} · asset:{" "}
            {result.asset_id}
          </p>
        </div>
      )}

      {tab === "ocr" && (
        <div className="tab-body">
          {result.ocr.text ? (
            <>
              <pre>{result.ocr.text}</pre>
              {result.ocr.blocks.length > 0 && (
                <div>
                  <h4>Blocks (v1: tách theo dòng, chưa có tọa độ)</h4>
                  <ul>
                    {result.ocr.blocks.map((b, i) => (
                      <li key={i}>{b.text}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <p className="note">Không có chữ trong ảnh (ocr_text trống).</p>
          )}
        </div>
      )}

      {tab === "objects" && (
        <div className="tab-body">
          {result.objects.length === 0 ? (
            <p className="note">
              Không có object nào (VLM không liệt kê được — xem summary). Box là ước
              lượng của model, không phải ground truth đo thật.
            </p>
          ) : (
            <>
              <p className="note">
                Box là ước lượng của model, không phải ground truth — kiểm tra lại
                trước khi dùng cho việc cần chính xác. Click một object để highlight
                box trên ảnh.
              </p>
              <ul className="object-list">
                {result.objects.map((o, i) => (
                  <li key={i}>
                    <button
                      className={highlight === o.label ? "active" : ""}
                      onClick={() => onHighlight(highlight === o.label ? null : o.label)}
                    >
                      {o.label}
                    </button>{" "}
                    {o.bbox
                      ? `[${o.bbox.map((v) => v.toFixed(2)).join(", ")}]`
                      : "(không có tọa độ)"}{" "}
                    {o.confidence !== null ? `· conf ${o.confidence}` : ""}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {tab === "confidence" && (
        <div className="tab-body">
          <p className="confidence">
            {result.confidence !== null ? result.confidence : "(VLM không báo confidence)"}
          </p>
          <p className="note">
            VLM tự báo, không phải đo thật — đừng dùng làm thước đo. Model đã được
            chứng minh gán nhãn sai mà confidence vẫn cao.
          </p>
        </div>
      )}

      {tab === "uncertainties" && (
        <div className="tab-body">
          {result.uncertainties.length === 0 ? (
            <p className="note">VLM không báo điều gì chưa chắc.</p>
          ) : (
            <ul>
              {result.uncertainties.map((u, i) => (
                <li key={i}>{u}</li>
              ))}
            </ul>
          )}
          {result.observations.length > 0 && (
            <div>
              <h4>Observations</h4>
              <ul>
                {result.observations.map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
