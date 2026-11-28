# vlm-vision — Dockerfile (ke-hoach-app.md §6).
# Build bằng Bun (khớp lockfile bun.lock) → chạy bằng Node 26-slim
# (server dùng node:sqlite, quyết định ở .bangiao/thay-doi-app.md §1).
# Build UI riêng (bun run build:ui) rồi mount dist vào container qua volume
# (compose đã khai sẵn) — image này chỉ chứa server.
FROM oven/bun:1.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY shared ./shared
RUN bun run build

FROM node:26-slim
WORKDIR /app
COPY package.json bun.lock ./
# node_modules từ stage build (khớp bun.lock, gồm cả devDeps — chấp nhận
# để tránh resolve lại bằng npm không lockfile).
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
EXPOSE 18082
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:18082/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENV MCP_TRANSPORT=streamable-http MCP_HTTP_PORT=18082 DATA_DIR=/app/data
CMD ["node", "dist/src/index.js"]
