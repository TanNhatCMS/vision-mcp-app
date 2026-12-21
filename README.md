# vlm-vision — MCP server thị giác (Qwen2.5-VL) + Vision Workbench

MCP server cho model AI text-only "xem được ảnh" bằng cách ủy quyền nhận thức
thị giác cho Qwen2.5-VL-3B chạy local (llama.cpp server). Mô hình
**Vision-as-a-Tool**: model suy luận và model thị giác tách riêng, đổi từng
model độc lập; Qwen chạy local nên kiểm soát dữ liệu và chi phí; model
text-only nào gọi được MCP cũng dùng chung dịch vụ này.

Server này chỉ là **client HTTP** tới llama-server đang host model — nó không
nhúng model, không quản lý vòng đời llama-server.

**Phiên bản 0.2.0** (chặng App, 28/11/2026): refactor theo
`.bangiao/ke-hoach-app.md` §1.4 (user không dùng OpenClaw → hoãn MCP App UI,
làm server-only + web UI độc lập). Server chạy **MCP SDK 2.x**
(`@modelcontextprotocol/server` 2.4.0 + `core` 2.4.0 + `node` 2.1.2) trên
**Node 26** (xem `.bangiao/thay-doi-app.md` §1 — Bun trên flex là 1.3.14,
không phải 1.4.5 user chỉ định, nên server ở lại Node; Bun chỉ build UI).

## Tool (11)

### Tool vision (model gọi) — 5 tool

| Tool | Việc | Field chính trong kết quả |
|---|---|---|
| `vision_inspect` | Mô tả tổng quan một ảnh | `summary` |
| `vision_ocr` | OCR — trích toàn bộ chữ trong ảnh | `ocr.text`, `ocr.blocks` |
| `vision_ask` | Hỏi đáp về ảnh (`question` bắt buộc) | `summary` (câu trả lời) |
| `vision_detect` | Liệt kê đối tượng + bounding box (0–1) | `objects[]` |
| `vision_compare` | So sánh hai ảnh | `summary` + `observations` |

Mỗi tool nhận **đúng 1 nguồn ảnh**: `asset_id` (ưu tiên — ảnh đã ingest,
xem dưới) HOẶC `image_base64` | `image_path` | `image_url` (tự ingest);
`vision_compare` nhận 1 nguồn cho mỗi ảnh (`image1_*` / `image2_*`). Thêm
`prompt` tùy chọn + `max_tokens` (mặc định 512, 64–1024). **Không bao giờ trả
base64 ảnh cho model** — kết quả chỉ có `asset_id` + metadata + phân tích.

### Tool asset (quản lý ảnh + crop + annotation) — 6 tool

| Tool | Việc |
|---|---|
| `upload_image` | Ingest ảnh (`image_base64` hoặc `image_path`) → trả `AssetRef` |
| `create_crop` | Cắt một vùng (`box` 0–1000 hoặc `relative` 0–1) → asset crop mới (con của asset gốc) |
| `get_thumbnail` | Thumbnail JPEG (mặc định 320px) dạng base64 — cho UI, không cho model |
| `save_annotation` | Lưu annotation box/note lên asset (`text` ≤ 2000 ký tự) |
| `delete_asset` | Xóa asset + file + thumbnail + annotations + cache (không cascade sang crop con) |
| `list_assets` | Liệt kê asset đã ingest (mặc định 20, tối đa 100) |

### Asset contract

```json
{ "asset_id": "img_5sh7bjuvjjpv", "width": 1600, "height": 1598, "sha256": "…", "mime_type": "image/jpeg" }
```

- `asset_id` = `img_` + 12 ký tự base32 của 60 bit đầu SHA-256 — ổn định theo
  nội dung, **trùng ảnh → cùng asset_id, không tạo file mới**.
- File lưu content-addressed `<sha256>.<ext>` trong `ASSET_DIR` (mặc định
  `<DATA_DIR>/assets`), thumbnail `<sha256>.thumb.jpg` (320px, JPEG q80).
- Metadata + annotations + cache trong SQLite `<DATA_DIR>/vision.db`.

### Shape response chung (5 tool vision)

```json
{
  "asset_id": "img_…",
  "task": "inspect",
  "summary": "…",
  "objects": [{ "label": "…", "bbox": [0.42, 0.10, 0.67, 0.76], "confidence": 0.95 }],
  "ocr": { "text": "…", "blocks": [{ "text": "…", "bbox": null }] },
  "observations": ["…"],
  "uncertainties": ["…"],
  "confidence": 0.86,
  "meta": { "model": "local-vlm", "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0 }, "elapsed_ms": 0, "cached": false, "comparison_method": "multi-image" }
}
```

- `objects[].bbox` dùng **hệ tọa độ 0–1** (gốc trên-trái, làm tròn 2 chữ số;
  nội bộ VLM vẫn 0–1000 rồi map ở boundary). Box là ước lượng của model,
  **không phải ground truth đo thật** — kiểm tra lại trước khi dùng cho việc
  cần chính xác. Nếu model không định vị được một đối tượng thì `bbox` là
  `null` thay vì đoán tọa độ; box không hợp lệ bị bỏ + ghi vào
  `uncertainties`. `ocr.blocks` v1 tách theo dòng của `ocr_text`, `bbox`
  luôn `null` (không bịa tọa độ).
- `confidence` là số 0–1 **do VLM tự đánh giá qua prompt**, không phải giá trị
  đo thật; `null` khi VLM không báo.
- `meta.comparison_method` chỉ có ở `vision_compare`: `"multi-image"` (2 ảnh
  trong 1 request) hoặc `"describe-then-compare"` (fallback khi server từ
  chối multi-image — mô tả riêng từng ảnh rồi so sánh qua text).
- `meta.cached=true` khi kết quả lấy từ cache (xem dưới).
- Crop không còn là tool riêng: `create_crop` tạo asset crop, rồi gọi
  `vision_inspect` trên asset crop đó (prompt ngắn 2–3 câu).

### Fail-closed

VLM chết / timeout / trả HTTP lỗi / nội dung rỗng → tool trả `isError: true`
với thông báo hướng hành động (vd kiểm tra `VLM_BASE_URL`, `GET
{base}/health`). **Không bao giờ** trả mô tả đoán mò khi VLM lỗi.

## Cache (SQLite, bền qua restart)

Cache trong bảng `analysis_cache`, khóa = `sha256 (của byte ảnh gốc) + crop +
task + prompt + model_version`. Giới hạn bằng `VLM_CACHE_MAX_ENTRIES` (mặc
định **500** hàng, `0` = tắt); vượt thì đuổi hàng cũ nhất (FIFO theo rowid).
**Cache bền qua restart/process** — cùng ảnh + prompt ở process khác vẫn hit
(kiểm chứng bằng integration case HTTP). Cache hit trả kèm
`meta.cached: true` và giữ nguyên `usage` của lượt gọi gốc. `delete_asset`
xóa cả cache rows của asset đó.

## Web UI độc lập (Vision Workbench)

Vite + React, build thành **1 file HTML** (`apps/vision-ui/dist/index.html`,
~248KB, JS/CSS inline hết, không CDN) bằng `bun run build:ui`. Server phục
vụ file đó tại **GET `/`** (và `/ui`) khi chạy streamable-http — cùng origin
với `/mcp` nên không cần CORS; server cũng trả CORS headers (`*`) để UI vẫn
chạy được khi mở từ vite preview/nơi khác. Không có bundle → GET `/` trả JSON
mô tả server.

UI có: upload (file / kéo-thả / paste Ctrl+V / ingest theo path server),
asset strip, crop bằng kéo chuột → tự động `vision_inspect` crop, 5 tác vụ
(Describe/OCR/Detect/Compare/Ask), bounding box overlay (click để highlight),
annotation box/note, **"Send result to model" = copy payload gọn (không
base64) vào clipboard** để dán vào chat bất kỳ — vì không có host MCP Apps
nên không có `updateModelContext`; UI ghi rõ điều này. Xem
`.bangiao/ke-hoach-app.md` §4.

## Cấu hình (env)

| Biến | Bắt buộc | Mặc định | Ý nghĩa |
|---|---|---|---|
| `VLM_PROVIDER` | Không | `openai-compatible` | `openai-compatible` cho llama.cpp/OpenAI/OpenRouter/Together/Groq và gateway tương thích; `anthropic` cho Claude Messages API. |
| `VLM_BASE_URL` | **Có** | — | Base URL của provider. OpenAI-compatible cần `/v1` (vd `https://api.openai.com/v1`); Anthropic dùng `https://api.anthropic.com` hoặc `https://api.anthropic.com/v1`. Thiếu → server từ chối khởi động. |
| `VLM_MODEL` | Không | `local-vlm` | Giá trị `model` gửi trong request, vd `gpt-4.1-mini`, `claude-3-5-sonnet-latest`. |
| `VLM_API_KEY` | Không | — | OpenAI-compatible gửi `Authorization: Bearer <key>`; Anthropic gửi `x-api-key`. Chỉ lấy từ env, không commit. |
| `VLM_TIMEOUT_MS` | Không | `300000` | Timeout mỗi lượt gọi VLM (đo thật: ảnh 768px prefill ~118s trên CPU flex, xem "Giới hạn context"). |
| `VLM_MAX_IMAGE_BYTES` | Không | `10485760` (10MB) | Trần kích thước ảnh sau giải mã / sau fetch. |
| `VLM_MAX_LONG_EDGE` | Không | `768` | Cạnh dài nhất (px) sau downscale. Xem "Giới hạn context" dưới. |
| `VLM_COMPARE_LONG_EDGE` | Không | `512` | Cạnh dài nhất cho MỖI ảnh của `vision_compare` (2 ảnh chia nhau context + prefill chậm dần khi prompt dài — đo thật 27/11). |
| `VLM_DEBUG` | Không | (tắt) | `1` = log text thô VLM trả về ra stderr (tối đa 3000 ký tự) để chẩn đoán lỗi parse. |
| `VLM_QUEUE_MAX` | Không | `5` | Số lượt gọi VLM chờ tối đa; quá thì lỗi "VLM đang bận". Các lượt gọi được serialize (llama.cpp CPU xử lý gần như tuần tự). |
| `VLM_FETCH_TIMEOUT_MS` | Không | `30000` | Timeout tải ảnh từ `image_url`. |
| `VLM_CACHE_MAX_ENTRIES` | Không | `500` | Số hàng cache SQLite tối đa (`0` = tắt cache). |
| `ALLOW_PRIVATE_IMAGE_URL` | Không | `false` | `true` chỉ để test: cho phép `image_url` trỏ tới host nội bộ. Mặc định chặn SSRF (private/loopback/link-local). |
| `MCP_TRANSPORT` | Không | `stdio` | `stdio` \| `streamable-http`. |
| `MCP_HTTP_HOST` | Không | `127.0.0.1` | Host bind khi chạy streamable HTTP. |
| `MCP_HTTP_PORT` | Không | `18082` | Port bind khi chạy streamable HTTP. |
| `MCP_HTTP_TOKEN` | Không | — | Nếu bind ra ngoài loopback mà không đặt token → server từ chối khởi động (fail-closed). Khi đặt: `/mcp` yêu cầu `Authorization: Bearer <token>` (`/health` và `/` vẫn mở). |
| `DATA_DIR` | Không | `./data` | Thư mục chứa `vision.db` + `assets/` (đường dẫn tuyệt đối sau khi resolve). |
| `ASSET_DIR` | Không | `<DATA_DIR>/assets` | Thư mục file ảnh content-addressed. |
| `VISION_UI_DIR` | Không | `<cwd>/apps/vision-ui/dist` | Thư mục chứa `index.html` của web UI để phục vụ tại GET `/`. |

## Chạy

```bash
npm install
npm run build

# stdio (client MCP spawn trực tiếp) — mặc định
VLM_BASE_URL=http://<host>:8080/v1 node dist/src/index.js

# streamable HTTP (gateway nối remote / web UI)
VLM_BASE_URL=http://<host>:8080/v1 MCP_TRANSPORT=streamable-http MCP_HTTP_PORT=18082 node dist/src/index.js
# GET /health → {"status":"ok"} ; MCP endpoint: POST /mcp ; web UI: GET /
```

Ví dụ gọi model vision bên thứ ba:

```bash
# OpenAI hoặc gateway tương thích OpenAI
VLM_PROVIDER=openai-compatible VLM_BASE_URL=https://api.openai.com/v1 \
  VLM_MODEL=gpt-4.1-mini VLM_API_KEY="$OPENAI_API_KEY" node dist/src/index.js

# Claude native Messages API
VLM_PROVIDER=anthropic VLM_BASE_URL=https://api.anthropic.com \
  VLM_MODEL=claude-3-5-sonnet-latest VLM_API_KEY="$ANTHROPIC_API_KEY" node dist/src/index.js
```

Ảnh được gửi dưới dạng `data:image/...;base64,...`; vì vậy các provider trên đều
nhận được ảnh từ `image_path`, `asset_id`, `image_url` và các tool vision hiện có.

Web UI:

```bash
bun run build:ui   # apps/vision-ui → dist/index.html (1 file)
```

Dev/test trên VM này: `bun run build` (tsc), `bun test tests/unit`
(unit, không cần VLM), `node tests/integration/run.mjs` (cần VLM stand-in,
xem dưới).

### Chạy bằng Docker

```bash
# Copy `.env.api.example` hoặc `.env.local.example` thành `.env`, rồi chọn đúng một mode.

# Dùng API tương thích OpenAI (OpenAI, OpenRouter, gateway nội bộ...)
docker compose --profile api up -d --build

# Hoặc chạy Qwen2.5-VL local qua llama.cpp.
# Đặt các file GGUF trong ./models, hoặc đổi LOCAL_MODELS_DIR trong .env.
docker compose --profile local up -d --build

# Tuỳ chọn: bật MinIO cùng project
docker compose --profile minio up -d

curl http://127.0.0.1:18082/health
```

`api` và `local` dùng cùng cổng host nên không bật đồng thời. Dockerfile tự build
web UI và đóng gói vào image; không cần chạy `bun run build:ui` hoặc mount thư mục
UI từ host trước khi `docker compose up`.

Profile `local-vlm` (llama-server nội bộ, chỉ test) và `minio` (S3 thay local
disk, tắt mặc định) xem `docker-compose.yml`.

## Đăng ký vào consumer

### OpenClaw (stdio — đường chính)

Trong `~/.openclaw/openclaw.json` (schema đã xác minh trên flex 27/11:
`mcp.servers.<tên>`, stdio dùng `command` + `args` + `env`):

```json
{
  "mcp": {
    "servers": {
      "vlm-vision": {
        "command": "/home/kietnt/.config/FlyEnv/app/nodejs/v26.12.1/bin/node",
        "args": ["/home/kietnt/vlm-vision-mcp/dist/index.js"],
        "env": { "VLM_BASE_URL": "http://<host-that-hosts-the-model>:8080/v1" }
      }
    }
  }
}
```

Kiểm tra: `openclaw mcp doctor vlm-vision --probe`. Gateway OpenClaw hot
reload config mới ở lượt chat tiếp theo (không cần restart vô cớ).
**Chưa đăng ký** — chờ user chốt consumer chính và địa chỉ host VLM thật.
(Lưu ý: user không dùng OpenClaw — quyết định 28/11; consumer chính vẫn chờ
chốt.)

### Gateway MetaMCP (streamable HTTP — đường thứ hai)

1. Chạy MCP server dạng streamable HTTP trên flex (xem "Chạy" ở trên).
2. Đăng ký qua dashboard gateway: MCP Servers → Add Server →
   `{name: "vlm-vision", type: "STREAMABLE_HTTP", url: "http://<host>:18082/mcp"}`
   → test → save → đưa vào namespace user chốt.
3. Tên tool qua gateway sẽ thêm tiền tố tên server + `__`
   (vd `vlm-vision__vision_inspect`).

Đã kiểm chứng 27/11: container gateway (`metamcp`, có `node` v24.22.1)
**tới được** service trên host flex qua IP Tailscale của flex
(`docker exec metamcp curl http://100.73.122.65:8080/health` trả về
response của llama-server). **Chưa đăng ký** — chờ user chốt namespace và
địa chỉ host VLM thật.

## Vận hành VLM host

MCP server **không** khởi động/kill llama-server. Operator của host chạy
container với `--restart unless-stopped` (lệnh bench gốc không có restart
policy — container chết là chết hẳn):

```bash
docker run -d --name vlm-server --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -v /path/to/models:/models \
  ghcr.io/ggml-org/llama.cpp:server \
  -m /models/Qwen2.5-VL-3B-Instruct-q4_k_m.gguf \
  --mmproj /models/Qwen2.5-VL-3B-Instruct-mmproj-f16.gguf \
  --host 0.0.0.0 --port 8080 -c 2048 --threads 4
curl -s http://127.0.0.1:8080/health  # {"status":"ok"}
```

### Giới hạn context — đo thật 27/11 (quan trọng)

llama-server bench chạy `-c 2048`. Ảnh thật tốn token thị giác theo diện
tích (Qwen2.5-VL chia ảnh thành patch ~28px):

| Ảnh gửi lên VLM | Token prompt (đo trên stand-in flex) | Vừa `-c 2048`? |
|---|---|---|
| Ảnh 1280px (1 ảnh) | 2394 | **Không** — server trả HTTP lỗi `request (2394 tokens) exceeds the available context size (2048 tokens)` |
| 2 ảnh ~1280px (compare multi-image) | 3346 / 4476 | **Không** |
| Ảnh 800x400 | 272 | Có |
| Ảnh 768px (mặc định mới) | ~750 ảnh + ~230 prompt + max 512 ≈ 1500 | Có |

Vì vậy `VLM_MAX_LONG_EDGE` mặc định là **768** (đo thật, hạ từ 1280 theo
kế hoạch §4.3). Ảnh lớn hơn được downscale giữ tỷ lệ, không xử lý gì thêm
(không threshold/upscale — bài học bench: tiền xử lý làm tệ đi).
Muốn gửi ảnh lớn hơn: vận hành host chạy `-c` lớn hơn (vd `-c 8192 -np 1`
— cùng tổng KV với `-c 2048 -np 4`, cần kiểm tra RAM host) rồi nới
`VLM_MAX_LONG_EDGE` qua env.

Lưu ý tốc độ: Qwen2.5-VL-3B trên CPU 4 nhân của flex xử lý prompt ~14
token/s lúc đầu nhưng **tụt còn ~5,9 token/s khi prompt dài** (đo thật:
prefill 2 ảnh 768px mới tới 1028/1800 token sau 174s); decode ~4,45
token/s. Một lượt ảnh 768px mất ~100–215s (độ lệch lớn giữa các lần chạy,
chưa rõ nguyên nhân — nghi CPU flex bị chiếm lúc khác); một lượt 2 ảnh
768px vượt timeout 300s nên `vision_compare` downscale mỗi ảnh về 512px
mặc định. `VLM_TIMEOUT_MS` mặc định 300s vì vậy (120s ban đầu làm mọi
lượt ảnh thật đều timeout giữa chừng). Host mạnh hơn sẽ nhanh hơn; cache
(cùng ảnh + prompt) làm lượt sau gần như tức thì (50–80ms).

## Bảo mật

- Không secret trong repo. `VLM_API_KEY` (nếu có) chỉ qua env.
- llama-server bind loopback trên host của nó; nếu MCP server ở máy khác
  cần tới được thì đi qua **Tailscale (riêng)** hoặc reverse proxy **có
  auth** — không mở port 8080 ra public không auth.
- MCP HTTP service bind `127.0.0.1` mặc định; chỉ mở ra ngoài loopback khi
  có `MCP_HTTP_TOKEN` (không token → từ chối khởi động). CORS mở `*` nhưng
  auth (nếu có) vẫn qua Bearer token; `/health` và `/` không yêu cầu auth.
- Validate input: Zod strict; đúng 1 nguồn ảnh; format allowlist
  (png/jpeg/webp, kiểm bằng magic bytes); size cap; `image_url` chặn SSRF
  (từ chối IP private/reserved/loopback/link-local + hostname `localhost`,
  tối đa 3 redirect, mỗi redirect kiểm tra lại); `image_path` phải là file
  tồn tại (không phải thư mục); `asset_id` không tồn tại → lỗi rõ ràng.
- Ảnh ingest được lưu xuống đĩa (`ASSET_DIR`, content-addressed) — đây là
  thiết kế của asset store, không phải cache tạm; chỉ log metadata (loại
  nguồn, bytes, format, ms, token, status) — không log byte ảnh/base64,
  không log nội dung prompt.

## Giới hạn đã biết

- **JSON của VLM có thể sai cú pháp hoặc bị cắt ở trần `max_tokens` → parser chịu lỗi (vòng sửa App 1, 28/11):**
  Parser trích JSON bằng brace-matching và vá lỗi xác định (thiếu `]`/`}`
  đóng, chuỗi cắt dở, phẩy thừa) — chỉ nhận bản vá nào parse được VÀ khớp
  shape; khi không vá được thì trích field `summary` nếu còn nguyên thay vì
  đổ JSON thô vào `summary`, và phân biệt uncertainty "bị cắt dở ở trần
  token" vs "sai cú pháp". Trước sửa, JSON thiếu `]` làm detect fail có hệ
  thống trên cat.jpg (3 lần integration + E2E). Tỉ lệ gốc: **trước sửa chặng
  server: 2/10 lượt VLM chạm trần** (Tester 27/11: compare text.png vs
  cat.jpg chạm trần 768 token; crop box mèo chạm trần 512 token); sau sửa
  chặng server (bỏ `objects` khỏi shape compare, crop 512 → 768 + summary
  2–3 câu): kiểm chứng lại đúng 2 case từng cắt — 2/2 parse sạch,
  completion 214 token/case (xa trần 768). Tỉ lệ sau sửa chỉ đo trên 2 case
  này, không phải tỉ lệ chung — lượt dài (detect ảnh đông, compare ảnh chi
  tiết) vẫn có thể cắt; gặp trường hợp đó tool vẫn trả success với cấu trúc
  suy giảm chứ không lỗi.
- **`vision_detect` không ổn định giữa các lần chạy (model 3B):** cùng ảnh
  mèo, cùng prompt, cùng max_tokens — có lần trả box mèo hợp lệ, có lần trả
  `objects: []`. Trường hợp thiếu `]` (model trả box đúng nhưng JSON lỗi 1
  ký tự) đã được parser chịu lỗi vá từ vòng sửa App 1; trường hợp model trả
  `objects: []` thật vẫn còn (phương sai của model, không phải lỗi code) —
  `create_crop` phụ thuộc box này nên cũng SKIP theo.
- **`vision_compare` cat vs cat:** model trả "similar features" thay vì
  "same/identical" — assertion regex đã chấp nhận "similar" từ vòng sửa
  App 1 (wording đúng ngữ nghĩa, ổn định 5 lần liên tiếp).
- **Nội dung clipboard của "Send result to model" chưa đọc trực tiếp trên
  browser desktop thật (P2-7):** code path đã review đúng
  (`navigator.clipboard.writeText` + try/catch + error banner), nhưng
  chrome-headless-shell chặn clipboard nên Tester E2E chỉ kiểm chứng được
  banner lỗi, chưa đọc được payload copy ra. Cần kiểm chứng trên Chrome
  desktop thật (127.0.0.1:18082, bấm Send rồi đọc clipboard) trước khi coi
  là xong — không chặn CHOT.
- `compare` summary vẫn có thể lẫn thuộc tính 2 ảnh (giới hạn model 3B) —
  đối chiếu `observations`/`ocr_text`, đừng tin summary làm ground truth
  từng ảnh.
- Box của `vision_detect` là ước lượng của model (xem "Shape response
  chung"); `confidence` là VLM tự báo, không phải đo thật.
- `vision_compare` dùng fallback `describe-then-compare` khi server từ chối
  multi-image hoặc khi 2 ảnh vượt context (xem bảng context ở trên); mỗi
  ảnh compare downscale về 512px mặc định (`VLM_COMPARE_LONG_EDGE`).
- Ảnh quá lớn bị downscale về 768px mặc định — chữ nhỏ có thể khó đọc hơn;
  nới `VLM_MAX_LONG_EDGE` + `-c` của host nếu cần.
- End-to-end với **host VLM thật chưa kiểm chứng** (chưa có địa chỉ host —
  test bằng stand-in trên flex, xem `.bangiao/thay-doi-app.md`).
- Đăng ký consumer (OpenClaw/gateway) chưa làm — chờ user chốt consumer
  chính + địa chỉ host thật.
- MCP App UI (hybrid, user chốt 27/11 ~21:22) **đang hoãn** — user không dùng
  OpenClaw (28/11), làm web UI độc lập thay thế trước; App UI làm sau khi
  user dùng Control UI. Xem `.bangiao/ke-hoach-app.md` §1.4 và
  `.bangiao/thay-doi-app.md`.
- **Docker build/compose chưa chạy thật:** mới chỉ render `docker compose
  config` kiểm chứng được mount UI; VM không start được container nên chưa
  build image hay chạy compose end-to-end trên máy nào.
- **Latency gọi VLM chênh lệch lớn giữa các lượt:** cùng 1 ảnh 768px, đo
  27/11 một lượt 87–215s; E2E 28/11 Describe 126s nhưng Detect chỉ 21s —
  phương sai tới ~8 lần, chưa rõ nguyên nhân; timeout mặc định 300s.
- **`delete_asset` (và các tool asset khác) model vẫn gọi được qua MCP:**
  rủi ro chấp nhận cho MVP; enforcement chỉ App được gọi để lại chặng
  MCP App.
- **`vision_detect` mới đo trên ít ảnh:** chủ yếu cat.jpg (+ text.png cho
  OCR); độ ổn định detect trên nhiều ảnh chưa đo.
