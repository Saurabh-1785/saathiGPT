FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN NODE_COMPILE_CACHE=/app/.cache/node npm run warm

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080 NODE_COMPILE_CACHE=/app/.cache/node
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/.cache ./.cache
COPY --from=build --chown=node:node /app/migrations ./migrations
USER node
EXPOSE 8080
CMD ["node", "dist/server.mjs"]
