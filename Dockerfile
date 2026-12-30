# The game in one image: the built client, and the server that serves it and runs the game.

FROM node:24-slim AS client
WORKDIR /app/client
RUN corepack enable && corepack prepare pnpm@11.6.0 --activate
COPY client/package.json client/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY client/ ./
COPY shared/ ../shared/
RUN pnpm build

FROM node:24-slim AS server
WORKDIR /app/server
RUN corepack enable && corepack prepare pnpm@11.6.0 --activate
COPY server/package.json server/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

# Node 24 (LTS) runs the server's TypeScript as it is, by type stripping.
FROM node:24-slim
WORKDIR /app/server
COPY --from=server /app/server/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src
COPY --from=client /app/client/dist /app/client/dist
ENV NODE_ENV=production HOST=0.0.0.0 MALL_ROOT=/app/client/dist
USER node
EXPOSE 8787
CMD ["node", "src/main.ts"]
