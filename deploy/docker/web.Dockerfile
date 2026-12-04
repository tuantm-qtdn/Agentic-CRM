# Web Vite + React + antd (SPA tĩnh, giao diện thống nhất với tool QTDN).
ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
ARG VITE_API_URL=http://localhost:4000
ARG VITE_REALTIME_URL=
ARG APP_VERSION=
ARG GIT_COMMIT=
# Địa chỉ API mặc định lúc build; khi chạy có thể đổi bằng CRM_API_URL, CRM_OIDC_* (xem serve.mjs).
ENV VITE_API_URL=${VITE_API_URL} VITE_REALTIME_URL=${VITE_REALTIME_URL} VITE_RELEASE=${GIT_COMMIT}
RUN pnpm install --frozen-lockfile && VITE_APP_VERSION=${APP_VERSION#v} pnpm --filter @crm/web build

FROM node:${NODE_VERSION}-bookworm-slim
ENV NODE_ENV=production PORT=3001
WORKDIR /app
COPY --from=build /repo/apps/web/dist ./dist
COPY --from=build /repo/apps/web/serve.mjs ./serve.mjs
USER node
EXPOSE 3001
CMD ["node", "serve.mjs"]
