# syntax=docker/dockerfile:1
FROM oven/bun:1.5 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY shared ./shared
COPY apps/vision-ui ./apps/vision-ui
RUN bun run build && bun run build:ui

FROM node:26-slim
WORKDIR /app
ENV MCP_TRANSPORT=streamable-http \
    MCP_HTTP_HOST=0.0.0.0 \
    MCP_HTTP_PORT=18082 \
    DATA_DIR=/app/data \
    VISION_UI_DIR=/app/ui
COPY package.json bun.lock ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/apps/vision-ui/dist ./ui
RUN mkdir -p /app/data
EXPOSE 18082
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:18082/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/src/index.js"]
