FROM node:22.24.0-bookworm-slim
WORKDIR /app
COPY . .
ENV FLEET_BIND=0.0.0.0 FLEET_UI=/app/public NODE_ENV=production
USER node
HEALTHCHECK --interval=5s --timeout=3s --retries=5 CMD ["node","-e","fetch('http://127.0.0.1:3210/health').then(async r=>process.exit(r.ok && (await r.json()).status==='ok'?0:1))"]
CMD ["node","dist/main.js"]
