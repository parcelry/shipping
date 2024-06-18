# syntax=docker/dockerfile:1

FROM node:18-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

FROM node:18-slim AS deps
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:18-slim
LABEL org.opencontainers.image.source=https://github.com/parcelry/shipping
LABEL org.opencontainers.image.title="parcelry shipping"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node package.json ./
USER node
EXPOSE 3000
# API by default; the worker and migrations use the same image:
#   node dist/worker.js | node dist/migrate.js
CMD ["node", "dist/server.js"]
