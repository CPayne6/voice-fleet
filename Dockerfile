FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git
RUN npm install -g pnpm@10.26.2
COPY . .
RUN pnpm install --frozen-lockfile && pnpm test
RUN pnpm --filter @fleet/control deploy --legacy --prod /runtime

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /runtime/ ./
COPY --from=build /app/apps/client/dist/ ./public/
COPY --from=build /app/apps/client/LICENSE ./public/vite-license.txt
ENV FLEET_BIND=0.0.0.0 FLEET_UI=/app/public NODE_ENV=production
USER node
HEALTHCHECK --interval=5s --timeout=3s --retries=5 CMD ["node","-e","fetch('http://127.0.0.1:3210/health').then(async r=>process.exit(r.ok && (await r.json()).status==='ok'?0:1))"]
CMD ["node","dist/main.js"]
