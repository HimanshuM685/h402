FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/merchant/package.json packages/merchant/package.json
RUN pnpm install --frozen-lockfile
COPY . .
ENV NODE_ENV=production
# command set per service in deploy/docker-compose.yml
CMD ["npx", "tsx", "apps/market/src/index.ts"]
