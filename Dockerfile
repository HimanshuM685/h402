FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/merchant/package.json packages/merchant/package.json
COPY apps/h402-frontend/package.json apps/h402-frontend/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @h402/frontend build
# one image, command set per service in docker-compose.yml
CMD ["npx", "tsx", "apps/market/src/index.ts"]
