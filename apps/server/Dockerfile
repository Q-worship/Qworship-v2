FROM node:20-alpine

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
RUN mkdir -p /app/.model-cache && \
    node -e "import('@xenova/transformers').then(async (t) => { t.env.cacheDir = '/app/.model-cache'; await t.pipeline('feature-extraction', process.env.EMBEDDING_MODEL || 'Xenova/all-MiniLM-L6-v2'); console.log('model cached'); })" \
    || echo "WARNING: model not pre-cached; it will download on first use"

# NOTE ON THE RUNTIME. This image is alpine (musl), and onnxruntime-node ships
# glibc binaries, so the native backend will not load here. It is an OPTIONAL
# dependency of @xenova/transformers, which falls back to WASM -- slower per
# call, correct either way. Verify on the first deploy that a search returns
# results rather than throwing; if the fallback does not engage, a
# glibc-based node image is the fix.

# Set production context
ENV NODE_ENV=production

EXPOSE 5000

# Start compiled dist app
CMD ["node", "apps/server/dist/index.js"]
