# Web Vite + React + antd (SPA tĩnh, giao diện thống nhất với tool QTDN).
ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
ARG VITE_API_URL=http://localhost:4000
ARG VITE_REALTIME_URL=
ENV VITE_API_URL=${VITE_API_URL} VITE_REALTIME_URL=${VITE_REALTIME_URL}
RUN pnpm install --frozen-lockfile && pnpm --filter @crm/web build

FROM node:${NODE_VERSION}-bookworm-slim
ENV NODE_ENV=production PORT=3001
WORKDIR /app
COPY --from=build /repo/apps/web/dist ./dist
COPY --from=build /repo/apps/web/serve.mjs ./serve.mjs
USER node
EXPOSE 3001
CMD ["node", "serve.mjs"]
