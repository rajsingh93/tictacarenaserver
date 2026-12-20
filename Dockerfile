# TicTacArena Backend — Google Cloud Run (asia-south1 / Mumbai)
FROM node:22-alpine AS base

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    SERVE_FRONTEND=false

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY db ./db
COPY scripts ./scripts

RUN chown -R node:node /app
USER node

EXPOSE 3000

CMD ["node", "src/server.js"]
