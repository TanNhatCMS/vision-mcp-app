# AOT Vision

<p align="center">
  <img src="docs/assets/aot-vision-readme.svg" width="160" alt="AOT Vision logo" />
</p>

<p align="center">
  <a href="https://github.com/aot-labs/aot-vision">GitHub</a> ·
  <a href="LICENSE">MIT License</a>
</p>

An MCP server and MCP App for image inspection, OCR, object detection, image comparison, and visual questions. It can use a local OpenAI-compatible vision model such as Qwen2.5-VL through llama.cpp, or a hosted vision API such as OpenAI.

The project exposes the same tools through MCP `stdio` and Streamable HTTP. MCP Apps-capable hosts can render the bundled AOT Vision interface next to tool results; other MCP clients receive normal text and structured JSON results.

## Features

- `vision_inspect` — describe an image and its visible details.
- `vision_ocr` — transcribe visible text.
- `vision_detect` — list objects and estimated bounding boxes.
- `vision_compare` — compare two images.
- `vision_ask` — answer a question about an image.
- Asset storage with content-addressed IDs, thumbnails, crops, annotations, and SQLite cache.
- MCP App UI for upload, crop, analysis, bounding-box inspection, and annotations.
- Local model or hosted API deployment modes.

## Requirements

- Bun 1.5+ for install, runtime, build, and tests.
- A vision model endpoint. Model weights are not included.

## Quick start with an API

```bash
cp .env.api.example .env
# Set VLM_API_KEY in .env
bun install
bun run demo:ui:build
bun run demo:ui
```

Open `http://127.0.0.1:18082/` to use the standalone UI. The CLI demo uses the same `.env` file:

```bash
bun run demo -- tests/fixtures/cat.jpg
```

The API mode defaults to `https://api.openai.com/v1` and `gpt-4.1-mini`. Any OpenAI-compatible vision endpoint can be configured with `VLM_BASE_URL`, `VLM_MODEL`, and `VLM_API_KEY`.

## Quick start with a local model

Place the model and multimodal projector files in `./models`, then copy and edit the local env file:

```bash
cp .env.local.example .env
bun run demo:ui:build
bun run demo:ui
```

The local model server must be running at `http://127.0.0.1:8080/v1`. For Docker, use the local Compose profile below.

## Docker

The Compose file provides separate profiles. `api` and `local` use the same host port and are mutually exclusive.

```bash
cp .env.api.example .env
docker compose --profile api up -d --build

# Or, with GGUF files in ./models:
cp .env.local.example .env
docker compose --profile local up -d --build
```

Check the service:

```bash
curl http://127.0.0.1:18082/health
```

The Docker build bundles the server with Bun and builds the single-file UI. The image uses Bun at runtime. Model weights stay outside the image and are mounted read-only in local mode.

## MCP connection

The Streamable HTTP endpoint is:

```text
https://<host>/mcp
```

For local development:

```text
http://127.0.0.1:18082/mcp
```

The server uses `MCP_HTTP_TOKEN` when it is bound outside loopback. Keep that token secret and configure it as a Bearer token in the MCP client.

## ChatGPT and MCP Apps

The server is ready to be added as a custom MCP server in ChatGPT when it is reachable through a public HTTPS endpoint or a supported Secure MCP Tunnel.

1. Add the server URL ending in `/mcp`.
2. Configure Bearer authentication if `MCP_HTTP_TOKEN` is enabled.
3. Install the server/plugin and enable the tools.
4. Ask ChatGPT to use `vision_inspect`, `vision_ocr`, or another vision tool.

The five vision tools reference `ui://aot-vision/vision-workbench.html`. MCP Apps-capable hosts render the AOT Vision UI in an iframe and communicate with it through the standard `postMessage` bridge. Standalone browsers continue to use the HTTP bridge.

Official references: [Add a custom MCP server](https://developers.openai.com/plugins/deploy/connect-chatgpt) and [Add UI to an MCP server](https://developers.openai.com/plugins/build/chatgpt-ui).

## Cloudflare Tunnel

Use the Cloudflared version managed by FlyEnv or another trusted Cloudflared installation. Do not commit `cloudflared.yml` or tunnel credentials.

```bash
cloudflared tunnel login
cloudflared tunnel create aot-vision
cloudflared tunnel route dns aot-vision vision.example.com
cloudflared --config cloudflared.yml tunnel run aot-vision
```

Use [cloudflared.example.yml](cloudflared.example.yml) as the starting point for the ingress config. The upstream service should be `http://127.0.0.1:18082`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `VLM_PROVIDER` | `openai-compatible` | `openai-compatible` or `anthropic`. |
| `VLM_BASE_URL` | required | Provider base URL, usually ending in `/v1` for OpenAI-compatible APIs. |
| `VLM_MODEL` | `local-vlm` | Model identifier sent to the provider. |
| `VLM_API_KEY` | — | Provider key; never commit it. |
| `VLM_TIMEOUT_MS` | `300000` | Per-request vision timeout. |
| `VLM_MAX_IMAGE_BYTES` | `10485760` | Maximum image size. |
| `VLM_MAX_LONG_EDGE` | `768` | Maximum long edge after downscaling. |
| `VLM_COMPARE_LONG_EDGE` | `512` | Long edge used for each image in comparisons. |
| `VLM_QUEUE_MAX` | `5` | Maximum queued vision requests. |
| `VLM_CACHE_MAX_ENTRIES` | `500` | SQLite cache size; `0` disables the cache. |
| `ALLOW_PRIVATE_IMAGE_URL` | `false` | Test-only override for private image URLs. |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `streamable-http`. |
| `MCP_HTTP_HOST` | `127.0.0.1` | HTTP bind host. |
| `MCP_HTTP_PORT` | `18082` | HTTP bind port. |
| `MCP_HTTP_TOKEN` | — | Bearer token required for non-loopback HTTP binds. |
| `DATA_DIR` | `./data` | SQLite database and asset storage directory. |
| `VISION_UI_DIR` | `apps/vision-ui/dist` | Directory containing the built UI `index.html`. |

See [.env.api.example](.env.api.example) and [.env.local.example](.env.local.example) for complete mode-specific templates.

## Development

```bash
bun install
bun run build
bun run build:ui
bun run test
bun run smoke
bun run format:check
bun run lint
```

`bun run build` typechecks the server and bundles it to `dist/index.js`. `bun run start` runs that bundle. The UI is bundled separately with the workspace Vite configuration.

The end-to-end test uses a local mock VLM and does not need a model endpoint:

```bash
bun run test:e2e
```

Integration tests call a configured real VLM endpoint:

```bash
bun run test:integration
```

See [examples/mcp-demo/README.md](examples/mcp-demo/README.md) for the CLI and standalone UI demos.

## Repository layout

```text
apps/vision-ui/       React MCP App and standalone web UI
packages/server/      MCP server, tools, VLM client, assets and SQLite cache
packages/shared/      Shared schemas exported as a workspace package
examples/mcp-demo/    Bun TypeScript CLI and standalone UI examples
scripts/              Bun TypeScript smoke and fixture tools
tests/                Unit, integration and end-to-end tests
.github/workflows/    GitHub Actions CI
Dockerfile            Bun production image
docker-compose.yml    API and local-model profiles
```

## Security notes

- Do not commit `.env`, API keys, Cloudflare credentials, model files, SQLite data, or asset files.
- Treat remote MCP servers and image URLs as untrusted input.
- Keep `ALLOW_PRIVATE_IMAGE_URL=false` outside controlled tests.
- Use HTTPS and authentication before exposing the MCP endpoint publicly.

## License

AOT Vision is released under the [MIT License](LICENSE).

Model providers, model weights, fonts, and other third-party assets may have
their own licenses and terms; review them separately before redistribution.
