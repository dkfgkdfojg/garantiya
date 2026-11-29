FROM node:26-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4180 \
    DB_PATH=/app/data/garantiya.sqlite \
    UPLOAD_DIR=/app/data/uploads \
    SEED_DEMO=0

WORKDIR /app

COPY package.json ./
COPY db.js server.js maintenance.js ./
COPY public ./public

RUN mkdir -p /app/data && chown -R node:node /app

USER node

VOLUME ["/app/data"]
EXPOSE 4180

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4180/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
