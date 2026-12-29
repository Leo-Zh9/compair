# syntax=docker/dockerfile:1
# Applies the versioned migrations, then exits. Build from the repository root.
FROM node:24-alpine
RUN npm install -g pnpm@10.20.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY db/package.json db/
RUN pnpm install --frozen-lockfile --prod --filter "@compair/db"
COPY db db
WORKDIR /repo/db
CMD ["node", "src/migrate.ts"]
