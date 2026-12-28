# Debian, NOT alpine. onnxruntime-node (semantic verse search) ships glibc
# binaries only and has no fallback under Node: on alpine it fails to load with
# "ld-linux-x86-64.so.2: No such file or directory".
FROM node:20-bookworm-slim

# Slim has neither curl nor wget, and container health checks need one.
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Install pnpm - pinned so this layer's cache invalidates on version bumps and
# builds stay deterministic (avoids resolving a different pnpm each build, which
# previously kept an older cached pnpm around even after workspace config changes)
RUN npm install -g pnpm@10.33.0

WORKDIR /app

# For monorepos, copying everything early avoids broken module links
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps ./apps
COPY packages ./packages

# Install all dependencies, then build shared BEFORE the server.
# The server runs as plain compiled JS (see CMD below), so @qworship/shared has
# to exist as JS too — node cannot load the .ts sources, and resolving them is
# what produced ERR_UNKNOWN_FILE_EXTENSION on boot.
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @qworship/shared build
RUN pnpm --filter @qworship/server build

# Local sentence embeddings for semantic verse search.
#
# The model (~90 MB) is downloaded on first use and cached. In a container that
# cache is ephemeral, so without this every cold start re-downloads it and the
# first search of the day pays ten seconds. Baked into the image instead, at a
# path the runtime is told about.
#
# ALLOWED TO FAIL, deliberately: a build host without reach to the model hub
# should still produce a working image -- the runtime downloads on demand, it
# is only slower. A hard failure here would take the whole deploy down for a
# feature that is not on the critical path.
ENV TRANSFORMERS_CACHE=/app/.model-cache
# Run from apps/server: pnpm installs the package there, not at the root, so
# from /app the import cannot resolve and the warning below hides it.
RUN mkdir -p /app/.model-cache && \
    cd apps/server && node -e "import('@xenova/transformers').then(async (t) => { t.env.cacheDir = '/app/.model-cache'; await t.pipeline('feature-extraction', process.env.EMBEDDING_MODEL || 'Xenova/all-MiniLM-L6-v2'); console.log('model cached'); })" \
    || echo "WARNING: model not pre-cached; it will download on first use"

# Set production context
ENV NODE_ENV=production

EXPOSE 5000

# Start compiled dist app
CMD ["node", "apps/server/dist/index.js"]
