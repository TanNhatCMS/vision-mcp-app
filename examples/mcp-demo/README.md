# MCP vision demo

Demo có hai cách kiểm tra MCP:

- `npm run demo:ui`: Vision MCP App có giao diện web.
- `npm run demo`: client CLI tối giản qua `stdio`.

## Demo có giao diện

Build và khởi động MCP server cùng Vision Workbench UI:

```bash
cp .env.example .env
# sửa VLM_API_KEY trong .env
npm run demo:ui:build
npm run demo:ui
```

Trên Windows PowerShell có thể copy bằng `Copy-Item .env.example .env`.
Demo tự đọc `.env` ở thư mục gốc repo; biến môi trường đã có sẵn trong shell sẽ
được ưu tiên hơn giá trị trong file.

Mở [http://127.0.0.1:18082/](http://127.0.0.1:18082/) trên trình duyệt. Giao diện hỗ trợ:

- upload/kéo-thả/paste ảnh;
- Inspect, OCR, Detect, Compare, Ask;
- hiển thị ảnh và bounding box;
- crop, annotation và cache;
- kết nối MCP qua `streamable-http` tại `/mcp`.

Có thể dùng model bên thứ ba bằng cách đặt `VLM_PROVIDER`, `VLM_BASE_URL`,
`VLM_MODEL`, `VLM_API_KEY` trước khi chạy `npm run demo:ui`.

## Demo CLI

Demo client CLI tối giản để kiểm tra MCP server bằng `stdio`. Script sẽ:

1. khởi động `dist/src/index.js`;
2. gọi `initialize` và `tools/list`;
3. gọi tool `vision_inspect` với một ảnh;
4. in kết quả có cấu trúc ra terminal.

## Chạy

Build server trước:

```bash
npm install
npm run build
```

Với llama.cpp/local VLM:

```bash
# macOS/Linux
VLM_BASE_URL=http://127.0.0.1:8080/v1 npm run demo
```

```powershell
# Windows PowerShell
$env:VLM_BASE_URL = "http://127.0.0.1:8080/v1"
npm run demo
```

Với model bên thứ ba tương thích OpenAI:

```bash
VLM_PROVIDER=openai-compatible \
VLM_BASE_URL=https://api.openai.com/v1 \
VLM_MODEL=gpt-4.1-mini \
VLM_API_KEY="$OPENAI_API_KEY" \
npm run demo -- tests/fixtures/cat.jpg
```

Với Claude:

```bash
VLM_PROVIDER=anthropic \
VLM_BASE_URL=https://api.anthropic.com \
VLM_MODEL=claude-3-5-sonnet-latest \
VLM_API_KEY="$ANTHROPIC_API_KEY" \
npm run demo -- tests/fixtures/cat.jpg
```

Có thể truyền ảnh khác ở tham số đầu tiên:

```bash
npm run demo -- /absolute/path/to/image.jpg
```

Mặc định script dùng `tests/fixtures/cat.jpg`. Server dùng `examples/mcp-demo/data`
cho SQLite/cache; thư mục này đã được bỏ qua khỏi git.
