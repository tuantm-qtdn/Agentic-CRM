# Image dùng chung cho server (api/ingest/realtime/llm-gateway) và worker.
# Build: docker build -f deploy/docker/node.Dockerfile --build-arg APP=server -t agentic-crm/server .
ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

FROM base AS build
ARG APP=server
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@crm/${APP}...
# Gói riêng app + phụ thuộc production (pnpm deploy) để image gọn.
RUN pnpm --filter=@crm/${APP} deploy --prod --legacy /out

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out /app
USER node
EXPOSE 3000 8081
CMD ["node", "dist/main.js"]
