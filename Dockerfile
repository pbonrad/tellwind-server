# Tellwind server image. Build context: repository root.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY contract contract
COPY server/tsconfig.json server/tsconfig.build.json server/
COPY server/src server/src
RUN npm run build --workspace server
COPY web/index.html web/vite.config.ts web/tsconfig.json web/
COPY web/public web/public
COPY web/src web/src
RUN npm run build --workspace web

FROM node:24-alpine
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
RUN npm ci --omit=dev --workspace server --include-workspace-root && npm cache clean --force
COPY contract contract
COPY server/migrations server/migrations
# the country map for border crossings (0.23, server/src/geo/countries.ts)
COPY server/data server/data
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
# the icon Unraid shows for the container (there is no common label for it)
LABEL net.unraid.docker.icon="https://raw.githubusercontent.com/pbonrad/tellwind-server/main/web/public/icon-512.png"
# Dozzle takes the icon itself: web/public/favicon.svg as base64 (renew it when the icon changes)
LABEL dev.dozzle.icon="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiByeD0iNyIgZmlsbD0iIzBiNWNhZCIvPjxwYXRoIGQ9Ik0xNiA1IEwxNiAyMyBMNyAyMyBaIiBmaWxsPSIjZmZmIi8+PHBhdGggZD0iTTE4IDkgUTI1IDE2IDI0IDIzIEwxOCAyMyBaIiBmaWxsPSIjY2ZlM2Y3Ii8+PHBhdGggZD0iTTYgMjUuNSBRMTYgMjkgMjYgMjUuNSIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjIiIGZpbGw9Im5vbmUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjwvc3ZnPgo="
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server/dist/main.js"]
