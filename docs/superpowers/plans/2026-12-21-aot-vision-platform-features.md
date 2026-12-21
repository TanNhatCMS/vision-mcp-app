# AOT Vision Platform Features Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn AOT Vision into a production-ready visual workspace with batch analysis, capture, presets, history, export, routing, annotation, authentication, observability, and evaluation.

**Architecture:** Keep the existing MCP tools and MCP App as the stable boundary. Add focused services behind them: job/history storage, preset registry, provider router, export renderer, auth/rate-limit middleware, and metrics. The UI consumes these through new MCP tools and remains usable in standalone HTTP mode.

**Tech Stack:** Bun, TypeScript, Node HTTP, MCP server/ext-apps, React/Vite single-file UI, SQLite, Sharp, Docker Compose.

**Spec:** User request: “triển khai hết đi” based on the proposed AOT Vision feature roadmap in chat.

## Global Constraints

- Preserve existing five vision tools and `asset://` resources.
- Keep local OpenAI-compatible vision endpoints and hosted APIs supported.
- Never return base64 image payloads to the model unless explicitly requested by a provider adapter.
- Keep SSRF protection, bearer authentication for non-loopback HTTP, and model/API secrets out of source control.
- Every subsystem must have unit tests and the UI build must remain single-file compatible.

## Review Focus

- Batch jobs must not exceed configured queue capacity or partially lose results.
- Camera input must fail gracefully when permission is denied or unavailable.
- Provider routing must not leak an API key to the wrong provider or silently fall back on malformed requests.
- Export must preserve asset IDs, bounding boxes, OCR, and uncertainty metadata.
- Authentication and rate limits must apply consistently to `/mcp` and asset-management tools.

---

### Task 1: Shared job, history, preset, and provider configuration

**Files:**
- Create: `packages/server/jobs.ts`, `packages/server/presets.ts`, `packages/server/model-router.ts`
- Modify: `packages/server/config.ts`, `packages/server/db.ts`, `packages/server/index.ts`
- Test: `tests/unit/jobs.test.ts`, `tests/unit/presets.test.ts`, `tests/unit/model-router.test.ts`

**Interfaces:**
- `JobStore.create(input): JobRecord`, `get(id): JobRecord | null`, `update(id, patch): JobRecord`, `list(query): JobRecord[]`.
- `PresetRegistry.list(): VisionPreset[]`, `resolve(id): VisionPreset`.
- `ModelRouter.run(request): Promise<VisionResult>` with provider/model selection and explicit fallback policy.

- [ ] Add SQLite tables for `jobs`, `job_results`, `presets`, and `model_runs`, including timestamps, status, prompt, model, provider, latency, and error fields.
- [ ] Add configuration for `VLM_ROUTING_MODE`, provider map, retention days, and job concurrency.
- [ ] Write tests for queued/running/succeeded/failed jobs, unknown presets, and no-fallback-on-auth errors.
- [ ] Implement the services and wire existing vision handlers through `ModelRouter` without changing their public schemas.
- [ ] Run the three unit test files and commit.

### Task 2: Batch analysis and history MCP tools

**Files:**
- Create: `packages/server/tools/create-batch-job.ts`, `packages/server/tools/get-job.ts`, `packages/server/tools/list-jobs.ts`
- Modify: `packages/server/index.ts`, `packages/server/vision.ts`
- Test: `tests/unit/batch-tools.test.ts`, `tests/integration/batch-http.test.mjs`

**Interfaces:**
- `create_batch_job({ asset_ids, task, preset_id?, question? })` returns `{ job_id, status, total }`.
- `get_job({ job_id })` returns progress and completed result summaries.
- `list_jobs({ limit?, status? })` returns newest jobs without image bytes.

- [ ] Write failing tests for empty batches, duplicate assets, queue-full behavior, progress, and persisted results.
- [ ] Implement bounded batch execution using the existing VLM queue.
- [ ] Register MCP tools and expose per-item errors without failing unrelated items.
- [ ] Run unit and integration tests and commit.

### Task 3: Presets, camera capture, and improved MCP App workflow

**Files:**
- Modify: `packages/vision-ui/src/App.tsx`, `packages/vision-ui/src/index.css`, `packages/server/presets.ts`
- Create: `packages/vision-ui/src/components/CameraCapture.tsx`, `packages/vision-ui/src/components/PresetPicker.tsx`
- Test: `tests/unit/presets.test.ts`, `packages/vision-ui/src/components/CameraCapture.test.tsx`

- [ ] Add preset picker for OCR document, receipt, UI inspection, product inspection, and free-form visual question.
- [ ] Add camera snapshot capture with permission-denied and unsupported-browser states.
- [ ] Add batch selection and progress view while preserving current upload/paste flows.
- [ ] Verify standalone and MCP App iframe modes, then build the UI.
- [ ] Commit the UI slice.

### Task 4: Annotation layers and corrected-result feedback

**Files:**
- Modify: `packages/server/tools/save-annotation.ts`, `packages/server/db.ts`, `packages/vision-ui/src/components/ImageView.tsx`, `packages/vision-ui/src/App.tsx`
- Create: `packages/server/tools/update-analysis.ts`
- Test: `tests/unit/annotation-tools.test.ts`, `tests/unit/analysis-feedback.test.ts`

- [ ] Support rectangle, polygon, point, and note annotations with normalized coordinates.
- [ ] Add edit/delete interactions and serialize annotations without image data.
- [ ] Add `update_analysis` for corrected OCR/object labels and confidence notes.
- [ ] Test coordinate validation, ownership by asset, and persisted corrections.
- [ ] Commit the annotation slice.

### Task 5: Export and visual search

**Files:**
- Create: `packages/server/export.ts`, `packages/server/search.ts`, `packages/server/tools/export-report.ts`, `packages/server/tools/search-assets.ts`
- Modify: `packages/server/db.ts`, `packages/server/index.ts`, `packages/vision-ui/src/App.tsx`
- Test: `tests/unit/export.test.ts`, `tests/unit/search.test.ts`

- [ ] Export Markdown, JSON, CSV, and self-contained HTML reports with asset IDs, OCR, objects, boxes, uncertainty, and model metadata.
- [ ] Build content-hash and embedding-provider interfaces; ship deterministic metadata/text search first and keep vector search optional.
- [ ] Add `search_assets` with label/OCR/preset/date filters and a clear response when embeddings are unavailable.
- [ ] Add UI actions for export and asset search.
- [ ] Commit the slice.

### Task 6: Authentication, quotas, and observability

**Files:**
- Create: `packages/server/auth.ts`, `packages/server/rate-limit.ts`, `packages/server/metrics.ts`, `packages/server/tools/get-metrics.ts`
- Modify: `packages/server/config.ts`, `packages/server/index.ts`, `docker-compose.yml`, `README.md`
- Test: `tests/unit/auth.test.ts`, `tests/unit/rate-limit.test.ts`, `tests/integration/auth-http.test.mjs`

- [ ] Add optional named API keys with hashed storage, scopes, and per-key rate limits while retaining `MCP_HTTP_TOKEN` compatibility.
- [ ] Apply auth and quota checks before MCP transport creation and record request ID, provider, latency, queue wait, cache hit, and failure category.
- [ ] Expose a protected metrics tool and `/metrics` JSON endpoint; never include keys or prompts containing secrets.
- [ ] Test unauthorized, scoped, quota-exceeded, and loopback behavior.
- [ ] Commit the production controls.

### Task 7: Evaluation suite and deployment documentation

**Files:**
- Create: `tests/eval/cases.json`, `tests/eval/run.mjs`, `docs/evaluation.md`, `docs/operations.md`
- Modify: `README.md`, `.env.api.example`, `.env.local.example`, `docker-compose.yml`
- Test: `tests/eval/smoke.test.mjs`

- [ ] Define fixture-based OCR, detection, compare, and visual-question cases with expected fields and tolerances.
- [ ] Add a runner reporting accuracy, latency, cache hit rate, provider/model, and failures as JSON/Markdown.
- [ ] Document retention, auth, routing, metrics, camera permissions, exports, and local/API deployment.
- [ ] Run all unit, integration, UI build, smoke, and evaluation tests.
- [ ] Commit the release documentation.

### Task 8: Final release gate

- [ ] Run `bun run build`, `bun run build:ui`, `bun test tests/unit`, `bun run smoke`, and integration tests with a configured endpoint.
- [ ] Verify Docker API/local profiles, public MCP auth, and the README logo/assets from a clean checkout.
- [ ] Review `git diff --check`, secrets, ignored model/data files, and generated artifacts.
- [ ] Create a release commit/tag only after all checks pass.
