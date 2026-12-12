# No `# syntax=` line: the frontend built into BuildKit reads cache mounts,
# and the line cost a registry lookup on every build.
#
# Both bases are pinned to the digest of their multi-arch index, so a build
# never looks a tag up and never picks up a new base unnoticed;
# scripts/deploy.sh warns when a tag has moved on (a Node or Debian
# security release). To move one:
#   docker buildx imagetools inspect <tag>     (its first "Digest:")
# node:24 (24.24.0 when pinned)
FROM node:24@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624 AS base
WORKDIR /app

RUN corepack enable \
  && npm cache clean --force

FROM base AS builder

# Read by nuxt.config.ts at build time (i18n base URL, Umami module): the
# runtime value in the VPS .env does not change what the bundle embeds.
ARG NUXT_SITE_URL
ARG NUXT_PUBLIC_UMAMI_HOST
ARG NUXT_PUBLIC_UMAMI_WEBSITE_ID

ENV NUXT_SITE_URL=${NUXT_SITE_URL}
ENV NUXT_PUBLIC_UMAMI_HOST=${NUXT_PUBLIC_UMAMI_HOST}
ENV NUXT_PUBLIC_UMAMI_WEBSITE_ID=${NUXT_PUBLIC_UMAMI_WEBSITE_ID}
# `nuxt build` runs out of Node's default heap. Builder stage only.
ENV NODE_OPTIONS=--max-old-space-size=4096

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  pnpm config set store-dir /pnpm/store \
  && pnpm install --frozen-lockfile

COPY . .

RUN NODE_ENV=production pnpm run build && pnpm run build:ops

RUN mkdir -p /app/storage/exports /app/storage/uploads

# Node 24 (LTS until 2028-04-30) on Debian 13: the -debian12 images are no
# longer updated. Still glibc, so MALLOC_ARENA_MAX below applies, and still
# /nodejs/bin/node, which the HEALTHCHECK calls.
# gcr.io/distroless/nodejs24-debian13:nonroot
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe AS runner

# Links the GHCR package to the repository, so it inherits the repository's
# access instead of starting as a private package nobody else can pull.
LABEL org.opencontainers.image.source="https://github.com/CREUP-DEV/asambleas" \
  org.opencontainers.image.description="CREUP Asambleas"

WORKDIR /app

# MALLOC_ARENA_MAX: glibc gives each thread that allocates its own malloc
# arena, up to eight per core the container sees; Node's threads (libuv's
# pool, V8's helpers, sharp's) leave freed memory scattered across them and
# the resident size only grows. Two arenas keep it close to what is in use,
# for the render and converter processes too, which inherit it.
ENV NODE_ENV=production \
  MALLOC_ARENA_MAX=2 \
  NITRO_PORT=3000 \
  HOST=0.0.0.0 \
  TZ=Europe/Madrid \
  EXPORT_STORAGE_DIR=/app/storage/exports \
  UPLOAD_STORAGE_DIR=/app/storage/uploads \
  FONTCONFIG_FILE=/app/fonts/fonts.conf

# The VPS deploy user is uid 1000 too, so the bind-mounted data directories it
# creates stay writable by the app.
USER 1000:1000

COPY --from=builder --chown=1000:1000 /app/.output /app/.output
# Every script pnpm build:ops bundles with its packages (migrations, the RBAC
# seed, the one-off recalculations), so its ENTRIES is the only list: the
# image carries no node_modules besides the one inside .output.
COPY --from=builder --chown=1000:1000 /app/dist/ops/ /app/ops/
COPY --from=builder --chown=1000:1000 /app/drizzle/meta /app/drizzle/meta
COPY --from=builder --chown=1000:1000 /app/drizzle/*.sql /app/drizzle/
COPY --from=builder --chown=1000:1000 /app/storage /app/storage
# Distroless has no fonts: without one librsvg leaves out the <text> of an
# SVG logo in Sala. Liberation Sans (OFL, already in the PDF assets) and a
# fontconfig naming it (FONTCONFIG_FILE above; deploy/fonts/fonts.conf).
COPY --from=builder /app/server/assets/fonts/LiberationSans-Regular.ttf \
  /app/server/assets/fonts/LiberationSans-Bold.ttf \
  /app/server/assets/fonts/LiberationSans-Italic.ttf \
  /app/server/assets/fonts/LiberationSans-BoldItalic.ttf \
  /app/server/assets/fonts/LICENSE-LiberationSans.txt \
  /app/deploy/fonts/fonts.conf \
  /app/fonts/

EXPOSE 3000
# /api/health answers 404 to proxied requests, so it only works from inside.
# Distroless has no `node` on PATH: the binary is /nodejs/bin/node. During the
# start period it checks every second, so a deploy's `up --wait` sees the new
# app healthy about a second after it listens instead of up to three.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s --retries=3 CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:'+(process.env.NITRO_PORT||'3000')+'/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["/app/.output/server/index.mjs"]
