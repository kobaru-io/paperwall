# Build from the repository root: the agent is an npm workspace, and its
# lockfile lives at the root.
#
#   docker build -f packages/agent/Dockerfile -t paperwall .

FROM node:24-slim AS builder

WORKDIR /app

# Workspace manifests first, so dependency layers are cached across code changes
COPY package.json package-lock.json ./
COPY packages/agent/package.json packages/agent/
COPY packages/sdk/package.json packages/sdk/
COPY packages/extension/package.json packages/extension/
COPY test/integration/package.json test/integration/
RUN npm ci --workspace=@kobaru/paperwall --ignore-scripts

COPY packages/agent/tsconfig.json packages/agent/tsup.config.ts packages/agent/
COPY packages/agent/src/ packages/agent/src/

RUN npm run build --workspace=@kobaru/paperwall

FROM node:24-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/agent/package.json packages/agent/
COPY packages/sdk/package.json packages/sdk/
COPY packages/extension/package.json packages/extension/
COPY test/integration/package.json test/integration/
RUN npm ci --workspace=@kobaru/paperwall --omit=dev --ignore-scripts \
    && npm cache clean --force

COPY --from=builder /app/packages/agent/dist packages/agent/dist

# The agent keeps its data in ~/.paperwall: point HOME at /app so that data
# lands in /app/.paperwall, the path to mount a volume on.
ENV NODE_ENV=production \
    HOME=/app
RUN mkdir -p /app/.paperwall && chown node:node /app/.paperwall
USER node

EXPOSE 4000

ENTRYPOINT ["node", "packages/agent/dist/cli.js"]
CMD ["serve"]
