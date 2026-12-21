// App.tsx — AOT Vision web UI độc lập (ke-hoach-app.md §1.4/§4).
// Chạy như MCP App trong ChatGPT hoặc standalone qua streamable-http.
// Layout §4.1: upload/paste/workspace | ảnh + bbox/crop | panel kết quả tab |
// hàng nút tác vụ + ô câu hỏi + Run + "Send result to model".
// "Send result to model" dùng updateModelContext trong MCP App, clipboard khi standalone.
import { useCallback, useEffect, useRef, useState } from "react";
import { McpHttpClient, buildModelPayload, type AssetListItem, type AnalysisResult } from "./lib/bridge.js";
import type { AnalysisTask } from "../../packages/shared/schemas/analysis.js";
import { ImageView, type CropRelative, type LocalAnnotation } from "./components/ImageView.js";
import { ResultPanel } from "./components/ResultPanel.js";
import logoMark from "./aot-vision-mark.svg";
import logoMarkWhite from "./aot-vision-mark-white.svg";

const TASKS: { id: AnalysisTask; label: string; tool: string }[] = [
  { id: "inspect", label: "Describe", tool: "vision_inspect" },
  { id: "ocr", label: "OCR", tool: "vision_ocr" },
  { id: "detect", label: "Detect", tool: "vision_detect" },
  { id: "compare", label: "Compare", tool: "vision_compare" },
  { id: "ask", label: "Ask", tool: "vision_ask" },
];

function defaultMcpUrl(): string {
  // Serve qua http(s) → mặc định same-origin /mcp (dù port nào); chỉ fallback
  // localhost:18082 khi mở file:// (không có origin).
  if (typeof window !== "undefined" && window.location.protocol.startsWith("http")) return "/mcp";
  return "http://127.0.0.1:18082/mcp";
}

export function App() {
  const [mcpUrl, setMcpUrl] = useState(defaultMcpUrl);
  const [token, setToken] = useState(() => localStorage.getItem("vlm-token") ?? "");
  const [client, setClient] = useState<McpHttpClient | null>(null);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  const [assets, setAssets] = useState<AssetListItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [results, setResults] = useState<Record<string, Partial<Record<AnalysisTask, AnalysisResult>>>>({});
  const [activeTask, setActiveTask] = useState<AnalysisTask>("inspect");
  const [question, setQuestion] = useState("");
  const [compareId, setCompareId] = useState<string | null>(null);
  const [running, setRunning] = useState<{ task: string; startedAt: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [cropMode, setCropMode] = useState(false);
  const [annotations, setAnnotations] = useState<Record<string, LocalAnnotation[]>>({});
  const [noteText, setNoteText] = useState("");
  const [serverPath, setServerPath] = useState("");
  const [copied, setCopied] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadAssets = useCallback(async (c: McpHttpClient) => {
    const r = await c.callTool("list_assets", { limit: 50 });
    const list = (r.structuredContent as { assets?: AssetListItem[] } | undefined)?.assets ?? [];
    setAssets(list);
    return list;
  }, []);

  const loadImage = useCallback(async (c: McpHttpClient, assetId: string) => {
    setImageLoading(true);
    try {
      const res = await c.readResource(`asset://${assetId}`);
      setImageUrl(`data:${res.mimeType};base64,${res.blob}`);
    } catch (e) {
      setError(`không tải được ảnh ${assetId}: ${e instanceof Error ? e.message : String(e)}`);
      setImageUrl(null);
    } finally {
      setImageLoading(false);
    }
  }, []);

  const connect = useCallback(async (url: string, tok: string) => {
    setConnected(null);
    setConnectError(null);
    const c = new McpHttpClient(url, tok || undefined);
    try {
      await c.initialize();
      const tools = await c.listTools();
      if (!tools.includes("vision_inspect")) {
        throw new Error(`server không có tool vision_inspect (tools: ${tools.join(", ")})`);
      }
      setClient(c);
      setConnected(true);
      const list = await loadAssets(c);
      if (list.length > 0) {
        setActiveId(list[0].asset_id);
        await loadImage(c, list[0].asset_id);
      }
    } catch (e) {
      setConnected(false);
      setConnectError(e instanceof Error ? e.message : String(e));
      setClient(null);
    }
  }, [loadAssets, loadImage]);

  useEffect(() => {
    connect(mcpUrl, token);
    // Chỉ kết nối lần đầu khi mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Đồng hồ đếm thời gian lượt đang chạy (VLM 90–250s/lượt trên stand-in).
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - running.startedAt) / 1000)), 500);
    return () => clearInterval(id);
  }, [running]);

  const selectAsset = useCallback(async (assetId: string) => {
    if (!client) return;
    setActiveId(assetId);
    setHighlight(null);
    await loadImage(client, assetId);
  }, [client, loadImage]);

  const uploadBase64 = useCallback(async (b64: string, filename?: string) => {
    if (!client) return;
    setError(null);
    try {
      const r = await client.callTool("upload_image", { image_base64: b64, filename });
      const sc = r.structuredContent as AssetListItem | undefined;
      if (r.isError || !sc?.asset_id) throw new Error("upload_image không trả asset_id");
      const list = await loadAssets(client);
      setAssets(list);
      await selectAsset(sc.asset_id);
    } catch (e) {
      setError(`upload thất bại: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [client, loadAssets, selectAsset]);

  const uploadFile = useCallback(async (file: File) => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
    }
    await uploadBase64(btoa(binary), file.name);
  }, [uploadBase64]);

  // Paste ảnh từ clipboard (Ctrl+V).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
      if (file) {
        e.preventDefault();
        uploadFile(file).catch(() => undefined);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [uploadFile]);

  const uploadFromPath = useCallback(async () => {
    if (!client || !serverPath.trim()) return;
    setError(null);
    try {
      const r = await client.callTool("upload_image", { image_path: serverPath.trim() });
      const sc = r.structuredContent as AssetListItem | undefined;
      if (r.isError || !sc?.asset_id) throw new Error("upload_image không trả asset_id");
      await loadAssets(client);
      await selectAsset(sc.asset_id);
      setServerPath("");
    } catch (e) {
      setError(`upload từ đường dẫn thất bại: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [client, serverPath, loadAssets, selectAsset]);

  const runTask = useCallback(async (task: AnalysisTask, assetIdOverride?: string) => {
    const targetId = assetIdOverride ?? activeId;
    if (!client || !targetId || running) return;
    if (task === "ask" && !question.trim()) {
      setError("hãy nhập câu hỏi trước khi chạy Ask.");
      return;
    }
    if (task === "compare") {
      const second = compareId ?? assets.find((a) => a.asset_id !== targetId)?.asset_id;
      if (!second) {
        setError("Compare cần 2 ảnh — upload thêm 1 ảnh hoặc chọn ảnh thứ 2.");
        return;
      }
    }
    setError(null);
    setRunning({ task, startedAt: Date.now() });
    setElapsed(0);
    try {
      const tool = TASKS.find((t) => t.id === task)?.tool ?? "vision_inspect";
      let args: Record<string, unknown>;
      if (task === "compare") {
        const second = compareId ?? assets.find((a) => a.asset_id !== targetId)?.asset_id;
        args = { image1_asset_id: targetId, image2_asset_id: second, max_tokens: 768 };
      } else if (task === "ask") {
        args = { asset_id: targetId, question: question.trim(), max_tokens: 512 };
      } else {
        args = { asset_id: targetId, max_tokens: 512 };
      }
      const r = await client.callTool(tool, args);
      if (r.isError) {
        const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
        throw new Error(text || `${tool} thất bại`);
      }
      const sc = r.structuredContent as AnalysisResult | undefined;
      if (!sc) throw new Error("tool không trả kết quả");
      setResults((prev) => ({
        ...prev,
        [targetId]: { ...prev[targetId], [task]: sc },
      }));
      setActiveTask(task);
    } catch (e) {
      setError(`chạy ${task} thất bại: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(null);
    }
  }, [client, activeId, running, question, compareId, assets]);

  const onCrop = useCallback(async (rel: CropRelative) => {
    if (!client || !activeId || running) return;
    setError(null);
    setRunning({ task: "crop", startedAt: Date.now() });
    setElapsed(0);
    let cropId: string | null = null;
    try {
      const r = await client.callTool("create_crop", { asset_id: activeId, relative: rel });
      const sc = r.structuredContent as { asset_id?: string } | undefined;
      if (r.isError || !sc?.asset_id) throw new Error("create_crop không trả asset_id");
      cropId = sc.asset_id;
      await loadAssets(client);
      setCropMode(false);
      await selectAsset(cropId);
    } catch (e) {
      setError(`crop thất bại: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(null);
    }
    // Phân tích crop sau khi đã chọn asset crop (truyền rõ assetId vì
    // state activeId chưa kịp cập nhật trong closure).
    if (cropId) await runTask("inspect", cropId);
  }, [client, activeId, running, loadAssets, selectAsset, runTask]);

  const saveBoxAnnotation = useCallback(async (label: string, bbox: [number, number, number, number]) => {
    if (!client || !activeId) return;
    try {
      const box = {
        x_min: Math.round(bbox[0] * 1000),
        y_min: Math.round(bbox[1] * 1000),
        x_max: Math.round(bbox[2] * 1000),
        y_max: Math.round(bbox[3] * 1000),
      };
      const r = await client.callTool("save_annotation", { asset_id: activeId, kind: "box", box, text: label });
      const sc = r.structuredContent as { annotation_id?: number } | undefined;
      if (!r.isError && sc?.annotation_id !== undefined) {
        setAnnotations((prev) => ({
          ...prev,
          [activeId]: [...(prev[activeId] ?? []), { id: sc.annotation_id as number, box: bbox, text: label }],
        }));
      }
    } catch (e) {
      setError(`lưu annotation thất bại: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [client, activeId]);

  const saveNote = useCallback(async () => {
    if (!client || !activeId || !noteText.trim()) return;
    try {
      const r = await client.callTool("save_annotation", { asset_id: activeId, kind: "note", text: noteText.trim() });
      const sc = r.structuredContent as { annotation_id?: number } | undefined;
      if (!r.isError && sc?.annotation_id !== undefined) {
        setAnnotations((prev) => ({
          ...prev,
          [activeId]: [...(prev[activeId] ?? []), { id: sc.annotation_id as number, box: null, text: noteText.trim() }],
        }));
        setNoteText("");
      }
    } catch (e) {
      setError(`lưu ghi chú thất bại: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [client, activeId, noteText]);

  const deleteActiveAsset = useCallback(async () => {
    if (!client || !activeId || running) return;
    if (!window.confirm(`Xóa asset ${activeId}? Không khôi phục được.`)) return;
    try {
      const r = await client.callTool("delete_asset", { asset_id: activeId });
      if (r.isError) throw new Error("delete_asset thất bại");
      const list = await loadAssets(client);
      setResults((prev) => {
        const next = { ...prev };
        delete next[activeId];
        return next;
      });
      setAnnotations((prev) => {
        const next = { ...prev };
        delete next[activeId];
        return next;
      });
      if (list.length > 0) await selectAsset(list[0].asset_id);
      else {
        setActiveId(null);
        setImageUrl(null);
      }
    } catch (e) {
      setError(`xóa asset thất bại: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [client, activeId, running, loadAssets, selectAsset]);

  const sendToModel = useCallback(async () => {
    const result = activeId ? results[activeId]?.[activeTask] : undefined;
    if (!result) return;
    const payload = buildModelPayload(result);
    try {
      await client?.updateModelContext(payload);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError("không copy được vào clipboard — trình duyệt chặn (cần HTTPS hoặc localhost).");
    }
  }, [activeId, results, activeTask]);

  const currentResult = activeId ? results[activeId]?.[activeTask] ?? null : null;
  const activeAsset = assets.find((a) => a.asset_id === activeId) ?? null;
  const otherAssets = assets.filter((a) => a.asset_id !== activeId);

  return (
    <div className="app">
      <header>
        <div className="brand-lockup">
          <picture>
            <source media="(prefers-color-scheme: dark)" srcSet={logoMarkWhite} />
            <img src={logoMark} alt="AOT Vision" className="brand-mark" />
          </picture>
        </div>
        <span className={`conn ${connected === true ? "ok" : connected === false ? "bad" : ""}`}>
          {connected === true ? "● đã nối MCP server" : connected === false ? "● chưa nối được" : "● đang nối…"}
        </span>
      </header>

      <section className="server-row">
        <label>
          MCP server
          <input value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="http://127.0.0.1:18082/mcp" />
        </label>
        <label>
          Token (nếu có)
          <input
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="MCP_HTTP_TOKEN (để trống nếu bind loopback)"
            type="password"
          />
        </label>
        <button
          onClick={() => {
            localStorage.setItem("vlm-token", token);
            connect(mcpUrl, token);
          }}
        >
          Kết nối
        </button>
        {connectError && <span className="error-inline">{connectError}</span>}
      </section>

      {error && (
        <div className="error-banner">
          {error} <button onClick={() => setError(null)}>✕</button>
        </div>
      )}

      <section
        className="upload-row"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
          if (file) uploadFile(file).catch(() => undefined);
        }}
      >
        <button onClick={() => fileInputRef.current?.click()} disabled={!client}>
          Upload ảnh
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) uploadFile(f).catch(() => undefined);
            e.target.value = "";
          }}
        />
        <span className="hint">Kéo-thả ảnh vào đây, hoặc paste (Ctrl+V).</span>
        <label className="path-input">
          Đường dẫn trên server
          <input
            value={serverPath}
            onChange={(e) => setServerPath(e.target.value)}
            placeholder="/đường/dẫn/ảnh.png"
            disabled={!client}
          />
          <button onClick={uploadFromPath} disabled={!client || !serverPath.trim()}>
            Ingest
          </button>
        </label>
      </section>

      {assets.length > 0 && (
        <section className="asset-strip">
          {assets.map((a) => (
            <button
              key={a.asset_id}
              className={a.asset_id === activeId ? "active" : ""}
              onClick={() => selectAsset(a.asset_id)}
              title={`${a.asset_id} · ${a.width}x${a.height} · ${a.mime_type}`}
            >
              {a.asset_id}
              <small>
                {a.width}x{a.height}
                {a.parent_asset_id ? " · crop" : ""}
              </small>
            </button>
          ))}
          <button
            className="refresh"
            onClick={() => client && loadAssets(client).catch(() => undefined)}
            disabled={!client}
          >
            ↻ Làm mới
          </button>
        </section>
      )}

      <main>
        <div className="left">
          <ImageView
            imageUrl={imageUrl}
            objects={currentResult?.objects ?? []}
            highlightLabel={highlight}
            onHighlight={setHighlight}
            cropMode={cropMode}
            onCrop={onCrop}
            annotations={activeId ? annotations[activeId] ?? [] : []}
          />
          {imageLoading && <p className="hint">Đang tải ảnh…</p>}
          {activeAsset && (
            <p className="meta-line">
              {activeAsset.asset_id} · {activeAsset.width}x{activeAsset.height} · {activeAsset.mime_type}
              {activeAsset.parent_asset_id ? ` · crop của ${activeAsset.parent_asset_id}` : ""}
            </p>
          )}
          <div className="asset-actions">
            <button onClick={() => setCropMode((v) => !v)} disabled={!client || !activeId || !!running}>
              {cropMode ? "✕ Hủy crop" : "✂ Crop (kéo vùng trên ảnh)"}
            </button>
            <input
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="Ghi chú cho ảnh…"
              disabled={!client || !activeId}
            />
            <button onClick={saveNote} disabled={!client || !activeId || !noteText.trim()}>
              Lưu ghi chú
            </button>
            <button onClick={deleteActiveAsset} disabled={!client || !activeId || !!running} className="danger">
              Xóa asset
            </button>
          </div>
          {(activeId ? annotations[activeId] ?? [] : []).filter((a) => !a.box).length > 0 && (
            <ul className="notes">
              {(activeId ? annotations[activeId] ?? [] : []).filter((a) => !a.box).map((a) => (
                <li key={a.id}>✎ {a.text}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="right">
          <ResultPanel result={currentResult} highlight={highlight} onHighlight={setHighlight} />
          {currentResult && currentResult.task === "detect" && currentResult.objects.length > 0 && (
            <div className="save-box-row">
              <span>Lưu box làm annotation:</span>
              {currentResult.objects
                .filter((o) => o.bbox)
                .slice(0, 5)
                .map((o, i) => (
                  <button key={i} onClick={() => saveBoxAnnotation(o.label, o.bbox as [number, number, number, number])}>
                    {o.label}
                  </button>
                ))}
            </div>
          )}
        </div>
      </main>

      <section className="taskbar">
        <div className="tasks">
          {TASKS.map((t) => (
            <button
              key={t.id}
              className={activeTask === t.id ? "active" : ""}
              onClick={() => setActiveTask(t.id)}
              disabled={!client || !activeId || !!running}
            >
              {t.label}
            </button>
          ))}
        </div>
        {activeTask === "compare" && (
          <label className="compare-pick">
            Ảnh thứ 2
            <select value={compareId ?? ""} onChange={(e) => setCompareId(e.target.value || null)} disabled={!client}>
              <option value="">(mới nhất khác ảnh hiện tại)</option>
              {otherAssets.map((a) => (
                <option key={a.asset_id} value={a.asset_id}>
                  {a.asset_id} ({a.width}x{a.height})
                </option>
              ))}
            </select>
          </label>
        )}
        {activeTask === "ask" && (
          <input
            className="question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Câu hỏi về ảnh…"
            disabled={!client || !activeId || !!running}
          />
        )}
        <button
          className="run"
          onClick={() => runTask(activeTask)}
          disabled={!client || !activeId || !!running}
        >
          {running ? `Đang chạy ${running.task}… ${elapsed}s` : "Run"}
        </button>
        <button onClick={sendToModel} disabled={!currentResult} title="Copy payload gọn (không base64) vào clipboard để dán vào chat với model">
          {copied ? "✓ Đã copy payload" : "Send result to model (copy)"}
        </button>
        {running && (
          <span className="hint">VLM 90–250s/lượt — không bấm Run chồng; không hủy được lượt đang chạy.</span>
        )}
      </section>

      <footer>
        <p>
          Web UI độc lập — gọi thẳng MCP server qua streamable-http (không cần host MCP
          Apps). "Send result to model" chỉ copy payload gọn vào clipboard (không
          base64) để dán vào chat; model không nhận ảnh trực tiếp từ UI này.
        </p>
      </footer>
    </div>
  );
}
