# syntax=docker/dockerfile:1

FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

FROM node:20-slim AS deps
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:20-slim
LABEL org.opencontainers.image.source=https://github.com/parcelry/shipping
LABEL org.opencontainers.image.title="parcelry shipping"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node package.json ./
USER 1000:1000
EXPOSE 3000 3900
# API by default; the worker, migrations and carrier-sandbox use the same image:
#   node dist/worker.js | node dist/migrate.js | node dist/sandbox/server.js
CMD ["node", "dist/server.js"]
