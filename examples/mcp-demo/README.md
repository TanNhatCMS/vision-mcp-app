# AOT Vision demo

This folder contains two small ways to try AOT Vision:

- a standalone MCP App UI over Streamable HTTP;
- a minimal CLI client over MCP `stdio`.

## Standalone UI

From the repository root:

```bash
cp .env.api.example .env
# Set VLM_API_KEY in .env
bun run demo:ui:build
bun run demo:ui
```

Open <http://127.0.0.1:18082/>. On Windows PowerShell, use
`Copy-Item .env.api.example .env` for the first step.

For a local OpenAI-compatible vision endpoint, copy `.env.local.example`
instead and set `VLM_BASE_URL` to the endpoint URL.

## CLI over stdio

```bash
bun run build
bun run demo -- tests/fixtures/cat.jpg
```

The CLI initializes an MCP session, lists the available tools, and calls
`vision_inspect` with the supplied image.
