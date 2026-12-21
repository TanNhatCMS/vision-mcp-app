# Bun examples

These examples run the MCP server directly from TypeScript with Bun. From the
repository root, install dependencies and configure a vision endpoint first:

```bash
bun install
cp .env.api.example .env
```

Set `VLM_API_KEY` in `.env` for the hosted API, or copy `.env.local.example` and
set `VLM_BASE_URL` for a local OpenAI-compatible endpoint.

## Inspect an image over stdio

```bash
bun run demo -- tests/fixtures/cat.jpg
```

The client starts the server as a child process, initializes an MCP session,
lists tools, and calls `vision_inspect`. Pass another image path as the first
argument to inspect a different file.

## Open the standalone UI

```bash
bun run demo:ui:build
bun run demo:ui
```

Open <http://127.0.0.1:18082/>. The UI and MCP endpoint share the server origin.
Press Ctrl+C to stop the server.

## Change demo settings

`DEMO_TIMEOUT_MS` controls how long the stdio client waits for a tool call.
`MCP_HTTP_HOST` and `MCP_HTTP_PORT` configure the standalone UI server. `DATA_DIR`
selects where demo assets and SQLite data are stored; by default they go under
`examples/mcp-demo/data/`.
