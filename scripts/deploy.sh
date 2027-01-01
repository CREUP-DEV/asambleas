#!/usr/bin/env bash
# Verifies the tree (pnpm verify) and rolls out the production image on the
# VPS: database dump, migrations, optional RBAC seed, app recreate, health
# wait, NGINX reload and old image cleanup. By default it builds nothing: it
# rolls out the image CI pushes for this commit (.github/workflows/verify.yml,
# `image`, which builds the last commit of each push to main), waiting for CI
# while the local verify runs (user's decision of 2026-12-12, as the web
# project's deploy.sh). With --build (--allow-dirty for a tree with
# uncommitted changes) it builds the image here during verify and pushes it
# once both pass. A tag
# GHCR already has is never pushed again: for a committed tree that image is
# rolled out instead.
# Usage: bash ./scripts/deploy.sh [--build] [--seed] [--allow-dirty]   (settings in the local .env, see DEPLOYMENT.md)
set -euo pipefail

# Settings, the build context and git all live at the repository root,
# whatever folder this is run from.
cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() {
  cat <<'EOF'
Usage:
  bash ./scripts/deploy.sh                verify and roll out the image CI pushed for this
                                  commit, waiting for CI if it is still building it.
                                  The tree must be clean and HEAD on origin/main; CI
                                  only builds the last commit of each push.
  bash ./scripts/deploy.sh --build        verify and build the image here, push it and roll
                                  it out (a commit whose tag GHCR already has is not
                                  built again: that image is rolled out)
  bash ./scripts/deploy.sh --seed         also run the RBAC seed (first deploy, or a new
                                  permission key or system role). It puts back
                                  every default grant, including ones removed by hand.
  bash ./scripts/deploy.sh --allow-dirty  --build for a tree with uncommitted changes,
                                  tagged <commit>-dirty-<UTC date>

Environment:
  DEPLOY_SKIP_VERIFY=1        skip `pnpm verify` (lint, format, types, i18n, tests)
  DEPLOY_REVERIFY=1           run `pnpm verify` even when it already passed on
                              this exact tree
  DEPLOY_BUILD_AFTER_VERIFY=1 --build: build the image after verify instead of
                              during it (both share the CPU: for a test that
                              fails under load)
  DEPLOY_IMAGE_WAIT=<seconds> how long to wait for CI's image (default 900)
  IMAGE=... / IMAGE_TAG=...   roll out that image from GHCR (a redeploy), never
                              waited for; with --build, the tag to build
  DEPLOY_ALLOW_IN_SESSION=1   deploy while an assembly is in session without
                              being asked, here or in the VPS re-check before
                              migrating (required when stdin is not a terminal)
EOF
}

# Minutes and seconds since the deploy started, on every step, so a slow
# deploy says where its time went.
elapsed() {
  printf '%d:%02d' $((SECONDS / 60)) $((SECONDS % 60))
}

log() {
  printf '== %s (%s) ==\n' "$1" "$(elapsed)"
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || {
    printf 'ERROR: %s is not available locally\n' "$1" >&2
    exit 1
  }
}

# Under WSL (what a bare `bash` typed in PowerShell resolves to) the Linux ssh
# reads the distro's own ~/.ssh, without the keys and host aliases of
# %USERPROFILE%\.ssh. Windows' ssh.exe authenticates like every other shell.
resolve_ssh_bin() {
  SSH_BIN=ssh
  if [ -n "${WSL_DISTRO_NAME:-}" ] && command -v ssh.exe >/dev/null 2>&1; then
    SSH_BIN=ssh.exe
  fi
  require_command "$SSH_BIN"
}

load_env_file() {
  if [ -f "$1" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$1"
    set +a
  fi
}

# AGENTS.md's verification checklist minus the build, which the image does.
# Under WSL the tree's node_modules were installed by Windows' pnpm, with
# Windows native binaries (esbuild, rollup), so run it through Windows too.
run_verify() {
  if [ -n "${WSL_DISTRO_NAME:-}" ] && command -v cmd.exe >/dev/null 2>&1; then
    cmd.exe /c pnpm verify
    return
  fi
  require_command pnpm
  pnpm verify
}

# Where a passing `pnpm verify` leaves the tree it checked (scripts/verify.mjs).
VERIFIED_TREE_FILE=node_modules/.cache/verify/tree

# The git tree of the working directory as it is, uncommitted and untracked
# files included, asked to scripts/verify.mjs, the one place that works it
# out (for its stamp too). Under WSL through Windows' node, like run_verify,
# so the git that stamped the tree is the one that hashes it now. Fails when
# node or git cannot tell, and then verify runs again: the safe side.
working_tree_hash() {
  local tree
  if [ -n "${WSL_DISTRO_NAME:-}" ] && command -v cmd.exe >/dev/null 2>&1; then
    tree="$(cmd.exe /c node scripts/verify.mjs --tree-hash 2>/dev/null)" || return 1
  else
    command -v node >/dev/null 2>&1 || return 1
    tree="$(node scripts/verify.mjs --tree-hash 2>/dev/null)" || return 1
  fi
  tree="$(printf '%s' "$tree" | tr -d '\r\n')"
  [ -n "$tree" ] || return 1
  printf '%s\n' "$tree"
}

# True when `pnpm verify` already passed on this very tree, say a deploy that
# failed on the VPS and is run again, or a verify run by hand just before.
already_verified() {
  local tree
  [ "${DEPLOY_REVERIFY:-}" != 1 ] || return 1
  [ -s "$VERIFIED_TREE_FILE" ] || return 1
  tree="$(working_tree_hash)" || return 1
  [ "$tree" = "$(tr -d '\r\n' <"$VERIFIED_TREE_FILE")" ]
}

# A read-only query on the production database, before anything is deployed.
# ASCII only: it travels %q-quoted through the remote login shell.
remote_query() {
  "$SSH_BIN" "$VPS_HOST" "cd $(printf '%q' "$COMPOSE_DIR") && docker compose exec -T $(printf '%q' "$COMPOSE_POSTGRES_SERVICE") psql -X -A -t -v ON_ERROR_STOP=1 -U $(printf '%q' "$DEPLOY_DB_USER") -d $(printf '%q' "$DEPLOY_DB_NAME") -c $(printf '%q' "$1") </dev/null" </dev/null
}

# The assemblies in session, one "<number> <type>" per line. ASCII only: it
# travels %q-quoted through the remote login shell, here and in remote_deploy.
IN_SESSION_QUERY="SELECT number::text || ' ' || type::text FROM assemblies WHERE status = 'in_session' ORDER BY start_date"

# An assembly in session is being followed live: recreating the app cuts the
# room off for a few seconds and a migration can change what it reads. Asked
# here, before verify and the build, so nobody is asked after a long wait; the
# remote side checks again before migrating, since one may open meanwhile.
# Without a terminal it refuses unless DEPLOY_ALLOW_IN_SESSION=1: deliberately
# stricter than going on, since a script cannot answer and a session is the
# one moment a deploy hurts. A failed query (first deploy, no table yet) only
# warns. Sets ALLOW_IN_SESSION for the remote check.
confirm_no_session() {
  local in_session reply
  ALLOW_IN_SESSION=false
  if [ "${DEPLOY_ALLOW_IN_SESSION:-}" = 1 ]; then
    ALLOW_IN_SESSION=true
  fi
  if ! in_session="$(remote_query "$IN_SESSION_QUERY")"; then
    printf 'WARNING: could not check for an assembly in session; going on\n' >&2
    return 0
  fi
  in_session="${in_session//$'\r'/}"
  [ -n "$in_session" ] || return 0

  printf 'WARNING: assembly in session: %s\n' "$(sed 's/^\([0-9]*\) /\1.ª /' <<<"$in_session" | paste -sd ',' | sed 's/,/, /g')" >&2
  printf '         Deploying recreates the app (a few seconds offline) and migrates its database.\n' >&2
  if [ "$ALLOW_IN_SESSION" = true ]; then
    printf '         DEPLOY_ALLOW_IN_SESSION=1: going on\n' >&2
    return 0
  fi
  if [ ! -t 0 ]; then
    printf 'ERROR: no terminal to confirm; set DEPLOY_ALLOW_IN_SESSION=1 to deploy anyway\n' >&2
    exit 1
  fi
  read -r -p 'Deploy anyway? [y/N] ' reply
  case "$reply" in
    y | Y | yes | YES | s | S | si | SI) ALLOW_IN_SESSION=true ;;
    *)
      printf 'Deploy cancelled\n' >&2
      exit 1
      ;;
  esac
}

# Users with more than one Google account linked: accounts_google_user_unique
# (migration 0078) cannot be created while there is one. Always 0 after it.
DUPLICATE_GOOGLE_QUERY="SELECT count(*) FROM (SELECT user_id FROM accounts WHERE provider_id = 'google' GROUP BY user_id HAVING count(*) > 1) d"

# Asked before verify and the build: the migration would fail anyway, minutes
# later. It only reads. A failed query (first deploy, no table yet) only
# warns: the migrations run in one transaction, so nothing is left half done.
check_google_accounts() {
  local duplicates
  duplicates="$(remote_query "$DUPLICATE_GOOGLE_QUERY" | tr -d '[:space:]')" || duplicates=
  if ! [[ "$duplicates" =~ ^[0-9]+$ ]]; then
    printf 'WARNING: could not check for users with two Google accounts; going on\n' >&2
    return 0
  fi
  if [ "$duplicates" -gt 0 ]; then
    printf 'ERROR: %s user(s) have more than one Google account linked, so migration 0078_google_identity would fail; nothing was deployed. Leave one account each first (DEPLOYMENT.md, «Cuentas de Google y cierre de sesiones»)\n' "$duplicates" >&2
    exit 1
  fi
  printf '    no user has two Google accounts\n'
}

# /api/internal/ is for the Intranet, over the Docker network: the VPS's vhost,
# edited by hand, must answer it with NGINX's own 404 and never reach the app.
# One GET from outside, before the deploy and after it; only a warning, since
# the endpoint also asks for its token.
check_internal_closed() {
  local answer status
  if ! command -v curl >/dev/null 2>&1 ||
    ! answer="$(curl -sS --max-time 15 -w '\n%{http_code}' "$BUILD_SITE_URL/api/internal/" </dev/null 2>/dev/null)"; then
    printf 'WARNING: could not ask %s/api/internal/ from here; check that NGINX answers it with a 404\n' "$BUILD_SITE_URL" >&2
    return 0
  fi
  status="${answer##*$'\n'}"
  if [ "$status" = 404 ] && grep -qi '<center>nginx' <<<"$answer"; then
    printf '    /api/internal/ is closed from outside\n'
    return 0
  fi
  printf 'WARNING: %s/api/internal/ answers %s and not with the 404 of NGINX: the vhost of the VPS lacks its "location ^~ /api/internal/" block (deploy/nginx/asambleas.creup.es.conf). Copy it and reload NGINX\n' "$BUILD_SITE_URL" "$status" >&2
}

# The image is built in the background, its output in BUILD_LOG so the two
# logs never interleave. While verify runs beside it (the two used to take
# some 6 and 4 minutes one after the other), the build only keeps the image
# in the local Docker and push_image sends it once both are done: nothing
# that failed verify ever reaches the registry. With the containerd image
# store (Docker Desktop's default) and a builder of the `docker` driver it is
# kept without being unpacked into containers' layers, which nothing here
# needs; otherwise (the classic store, or a docker-container or remote
# builder, whose `type=image` output stays in BuildKit's own store) it is
# loaded, as before. When verify already passed, or is skipped, BuildKit
# pushes it itself, both tags at once, with any driver.
BUILD_PID=
BUILD_LOG=
BUILD_STARTED=
BUILD_PUSHED=false

# True when the local Docker keeps images in containerd's store.
containerd_image_store() {
  local status
  status="$(docker info --format '{{range .DriverStatus}}{{index . 1}} {{end}}' 2>/dev/null || true)"
  [[ "$status" == *io.containerd.snapshotter* ]]
}

# True when the active buildx builder uses the `docker` driver, the only one
# whose `type=image` output lands in the local Docker's image store. This
# buildx's `inspect` has no --format, so its "Driver:" line is read, whole,
# since `docker-container` also starts with docker.
docker_driver_builder() {
  docker buildx inspect 2>/dev/null | tr -d '\r' | grep -Eq '^Driver:[[:space:]]+docker[[:space:]]*$'
}

# The Dockerfile pins its bases by digest, so a Node or Debian security
# release never reaches a build by itself. Beside the build, the registry is
# asked which digest each pinned tag names today; a pin that no longer
# matches is a warning once the build is done, never a stop, and nothing is
# said when the registry could not be asked or has not answered by then.
BASE_CHECK_FILE=
start_base_check() {
  BASE_CHECK_FILE="$(mktemp)"
  (
    while read -r ref; do
      tag="${ref%@*}"
      current="$(docker buildx imagetools inspect "$tag" --format '{{.Manifest.Digest}}' </dev/null 2>/dev/null | tr -d '\r\n')" || continue
      if [[ "$current" == sha256:* ]] && [ "$current" != "${ref##*@}" ]; then
        printf 'WARNING: %s now names %s, not the digest the Dockerfile pins: move the pin (the comment above its FROM says how)\n' "$tag" "$current"
      fi
    done < <(sed -n 's/^FROM[[:space:]]\{1,\}\([^[:space:]]*@sha256:[0-9a-f]\{64\}\).*/\1/p' Dockerfile)
    # Not once report_base_check has given up on it and removed the file.
    if [ -e "$BASE_CHECK_FILE" ]; then
      : >"$BASE_CHECK_FILE.done"
    fi
  )>"$BASE_CHECK_FILE" 2>/dev/null &
}

# Never waits: a check still running is left to finish on its own.
report_base_check() {
  [ -n "$BASE_CHECK_FILE" ] || return 0
  if [ -e "$BASE_CHECK_FILE.done" ]; then
    cat "$BASE_CHECK_FILE" >&2
  fi
  rm -f "$BASE_CHECK_FILE" "$BASE_CHECK_FILE.done"
  BASE_CHECK_FILE=
}

# $1: "push" (verify passed or is skipped) or "keep" (verify still to pass).
start_build() {
  local output="$1"
  local args=(
    --platform "$DOCKER_PLATFORM"
    --build-arg "NUXT_SITE_URL=$BUILD_SITE_URL"
    --build-arg "NUXT_PUBLIC_UMAMI_HOST=${NUXT_DEPLOY_UMAMI_HOST:-}"
    --build-arg "NUXT_PUBLIC_UMAMI_WEBSITE_ID=${NUXT_DEPLOY_UMAMI_WEBSITE_ID:-}"
    -t "$IMAGE"
  )
  # :latest only ever names a committed build.
  if [ "$DIRTY" = false ]; then
    args+=(-t "${IMAGE_NAME}:latest")
  fi

  BUILD_LOG="$(mktemp)"
  BUILD_STARTED=$SECONDS
  if docker buildx version >/dev/null 2>&1; then
    if [ "$output" = push ]; then
      args+=(--push)
      BUILD_PUSHED=true
    elif docker_driver_builder && containerd_image_store; then
      args+=(--output type=image,unpack=false)
    else
      args+=(--load)
    fi
    log "Build $IMAGE (embeds $BUILD_SITE_URL), log in $BUILD_LOG"
    docker buildx build "${args[@]}" . >"$BUILD_LOG" 2>&1 &
  else
    log "Build $IMAGE (embeds $BUILD_SITE_URL), log in $BUILD_LOG"
    docker build "${args[@]}" . >"$BUILD_LOG" 2>&1 &
  fi
  BUILD_PID=$!
}

# Stops a build still running (verify failed, Ctrl-C, any error). Under Git
# Bash the docker client is a Windows process that a signal does not reach,
# so its whole tree goes through taskkill; BuildKit cancels the build when
# its client goes.
stop_build() {
  [ -n "$BUILD_PID" ] || return 0
  if kill -0 "$BUILD_PID" 2>/dev/null; then
    printf 'Stopping the image build\n' >&2
    if [ -r "/proc/$BUILD_PID/winpid" ] && command -v taskkill >/dev/null 2>&1; then
      taskkill //T //F //PID "$(cat "/proc/$BUILD_PID/winpid")" >/dev/null 2>&1 || true
    else
      pkill -TERM -P "$BUILD_PID" 2>/dev/null || true
      kill "$BUILD_PID" 2>/dev/null || true
    fi
  fi
  wait "$BUILD_PID" 2>/dev/null || true
  BUILD_PID=
}

finish_build() {
  local status=0
  if kill -0 "$BUILD_PID" 2>/dev/null; then
    log "Wait for the image build"
  fi
  wait "$BUILD_PID" || status=$?
  BUILD_PID=
  if [ "$status" -ne 0 ]; then
    printf 'ERROR: the image build failed (exit %s); its last lines, the whole log in %s:\n' "$status" "$BUILD_LOG" >&2
    tail -n 60 "$BUILD_LOG" >&2
    exit 1
  fi
  # Nuxt's own split of its build time, the one line worth keeping.
  grep -E 'config [0-9.]+m?s · modules' "$BUILD_LOG" | sed 's/^#[0-9]* [0-9.]* /    nuxt build: /' || true
  if [ "$BUILD_PUSHED" = true ]; then
    printf '    image built and pushed in %ds\n' $((SECONDS - BUILD_STARTED))
  else
    printf '    image built in %ds\n' $((SECONDS - BUILD_STARTED))
  fi
  rm -f "$BUILD_LOG"
}

# Asks GHCR whether it has IMAGE; only its manifest, the PC never needs the
# image itself. Sets REGISTRY_STATE (called as is, never in $(...), so the
# globals reach the caller) to "present", "absent" (the registry answered
# that the tag does not exist) or "unknown" (it could not be asked: no login
# for a private package, the network); for "unknown", REGISTRY_ERROR holds
# the registry's last line.
REGISTRY_STATE=
REGISTRY_ERROR=
registry_image_state() {
  local err inspect=(docker manifest inspect)
  REGISTRY_STATE=unknown
  REGISTRY_ERROR=
  if docker buildx version >/dev/null 2>&1; then
    inspect=(docker buildx imagetools inspect)
  fi
  err="$(mktemp)"
  if "${inspect[@]}" "$IMAGE" </dev/null >/dev/null 2>"$err"; then
    rm -f "$err"
    REGISTRY_STATE=present
    return 0
  fi
  # imagetools says "<ref>: not found"; docker manifest "manifest unknown"
  # or "no such manifest".
  if grep -Eqi 'not found|manifest unknown|no such manifest' "$err"; then
    REGISTRY_STATE=absent
  else
    REGISTRY_ERROR="$(tail -n 1 "$err" | tr -d '\r')"
  fi
  rm -f "$err"
}

# An image from GHCR (the default, or a build whose tag GHCR already has): the
# VPS pulls IMAGE from GHCR, so GHCR must have it.
# $1: "warn" (before verify: CI may still be building it) or "require".
REGISTRY_CHECKED=false
check_registry_image() {
  local mode="$1"
  [ "$REGISTRY_CHECKED" = false ] || return 0
  registry_image_state
  if [ "$REGISTRY_STATE" = present ]; then
    REGISTRY_CHECKED=true
    printf '    %s is in GHCR\n' "$IMAGE"
    return 0
  fi
  if [ "$mode" = warn ]; then
    printf 'WARNING: %s is not in GHCR yet (CI still building it?); checked again after verify\n' "$IMAGE" >&2
    return 0
  fi
  if [ "$REGISTRY_STATE" = absent ]; then
    printf 'ERROR: %s is not in GHCR\n' "$IMAGE" >&2
  else
    printf 'ERROR: GHCR could not be asked for %s: %s\n' "$IMAGE" "$REGISTRY_ERROR" >&2
  fi
  if [ "$IMAGE_GIVEN" = false ]; then
    printf '       CI pushes it some minutes after the commit reaches main, once verify passes there\n' >&2
    printf '       (GitHub, Actions, Verify, job image), and only for the last commit of each push:\n' >&2
    printf '       an earlier commit of the same push never gets one. Check that the commit is pushed\n' >&2
    printf '       and was the last of its push, that the run finished green and that the package gives\n' >&2
    printf '       this repository write access (DEPLOYMENT.md). Then run this again (verify is not\n' >&2
    printf '       repeated on the same tree), or build the image here with --build.\n' >&2
  fi
  exit 1
}

# The state of CI's push run for commit $1, from GitHub's API (the repository
# is public, so no token): none (no run: an earlier commit of a push, which CI
# never builds, or a push GitHub has not picked up yet), running, success,
# failed, or unknown (the API could not be asked, e.g. past its hourly limit
# for anonymous callers). As the web project's deploy.sh does.
ci_run_state() {
  local json total status conclusion
  if ! json="$(curl -fsS --max-time 15 \
    "https://api.github.com/repos/${CI_REPOSITORY}/actions/runs?event=push&head_sha=$1" 2>/dev/null)"; then
    echo unknown
    return
  fi
  total="$(grep -o '"total_count": *[0-9]*' <<<"$json" | head -n 1 | grep -o '[0-9]*$')"
  if [ -z "$total" ]; then
    echo unknown
    return
  fi
  if [ "$total" = 0 ]; then
    echo none
    return
  fi
  # The newest run comes first (a re-run included).
  status="$(grep -o '"status": *"[a-z_]*"' <<<"$json" | head -n 1 | grep -o '"[a-z_]*"$' | tr -d '"')"
  conclusion="$(grep -o '"conclusion": *\("[a-z_]*"\|null\)' <<<"$json" | head -n 1 | sed 's/.*: *//' | tr -d '"')"
  if [ "$status" != completed ]; then
    echo running
  elif [ "$conclusion" = success ]; then
    echo success
  else
    echo failed
  fi
}

# The default deploy: the image CI builds for HEAD (.github/workflows/verify.yml,
# job `image`). Returns once GHCR has it; while CI is still running, waits for
# it up to DEPLOY_IMAGE_WAIT seconds. Stops at once when it will never come: no
# CI run for the commit, a failed one, or one that passed without pushing it.
# A named IMAGE or IMAGE_TAG is never waited for: GHCR must have it.
CI_POLL_SECONDS=15
wait_for_ci_image() {
  [ "$REGISTRY_CHECKED" = false ] || return 0
  if [ "$IMAGE_GIVEN" = true ]; then
    check_registry_image require
    return 0
  fi
  local started=$SECONDS next_ci=0 state=unknown announced=false
  while :; do
    registry_image_state
    case "$REGISTRY_STATE" in
      present)
        REGISTRY_CHECKED=true
        printf '    %s is in GHCR\n' "$IMAGE"
        return 0
        ;;
      unknown)
        check_registry_image require
        ;;
    esac

    # GitHub's API at most once a minute: anonymous callers get 60 requests an hour.
    if [ "$SECONDS" -ge "$next_ci" ]; then
      next_ci=$((SECONDS + 60))
      state="$(ci_run_state "$head_sha")"
      case "$state" in
        none)
          # A push GitHub has not picked up yet looks the same for a few
          # seconds; only the tip of origin/main can be one.
          if [ "$head_sha" != "$(git rev-parse origin/main)" ] || [ $((SECONDS - started)) -ge 90 ]; then
            printf 'ERROR: CI has no run for %s, so it will never have an image: CI builds only the last commit of each push to main. Deploy that commit, or build this one here with --build\n' "${head_sha:0:8}" >&2
            exit 1
          fi
          ;;
        failed)
          printf 'ERROR: CI failed for %s (GitHub, Actions, Verify), so it has no image: fix it and push, or build here with --build\n' "${head_sha:0:8}" >&2
          exit 1
          ;;
        success)
          # The image is pushed before the run ends; check once more in case it just landed.
          registry_image_state
          if [ "$REGISTRY_STATE" = present ]; then
            REGISTRY_CHECKED=true
            printf '    %s is in GHCR\n' "$IMAGE"
            return 0
          fi
          printf 'ERROR: CI passed for %s but GHCR has no %s: look at the run'"'"'s image job (the package must give this repository write access, DEPLOYMENT.md), or build here with --build\n' "${head_sha:0:8}" "$IMAGE" >&2
          exit 1
          ;;
      esac
    fi

    if [ $((SECONDS - started)) -ge "$DEPLOY_IMAGE_WAIT" ]; then
      printf 'ERROR: %s is still not in GHCR after %ss (CI: %s); run this again later, or build here with --build\n' "$IMAGE" "$DEPLOY_IMAGE_WAIT" "$state" >&2
      exit 1
    fi
    if [ "$announced" = false ]; then
      log "Wait for CI to push $IMAGE (CI: $state; up to ${DEPLOY_IMAGE_WAIT}s, Ctrl-C stops)"
      announced=true
    fi
    sleep "$CI_POLL_SECONDS"
  done
}

# Tags are immutable: the VPS pulls with --policy missing, and CI and this
# script may build the same commit with different settings (the repository's
# variables, this .env). So a build whose tag GHCR already has is not pushed
# again: with a committed tree the image there is deployed instead (CI built
# it, or an earlier run of this script), as without --build.
# A dirty tree's own tag carries the time and is never checked; one named
# with IMAGE or IMAGE_TAG that GHCR has stops, since the image there is not
# this tree. Sets USE_REGISTRY_IMAGE.
USE_REGISTRY_IMAGE=false
check_tag_unused() {
  if [ "$DIRTY" = true ] && [ "$IMAGE_GIVEN" = false ]; then
    return 0
  fi
  registry_image_state
  case "$REGISTRY_STATE" in
    absent) return 0 ;;
    unknown)
      printf 'ERROR: GHCR could not be asked whether it already has %s (%s); tags are never pushed twice, so nothing was built. Log in to ghcr.io (GHCR_USERNAME and GHCR_TOKEN) or try again\n' "$IMAGE" "$REGISTRY_ERROR" >&2
      exit 1
      ;;
  esac
  if [ "$DIRTY" = true ]; then
    printf 'ERROR: %s is already in GHCR and is not this tree with its uncommitted changes; tags are never pushed twice: name another IMAGE_TAG, or leave it out to get a dirty tag of its own\n' "$IMAGE" >&2
    exit 1
  fi
  printf 'NOTICE: %s is already in GHCR (built by CI or by an earlier deploy, with its own build settings): deploying that image, not building nor pushing it again; latest does not move\n' "$IMAGE" >&2
  USE_REGISTRY_IMAGE=true
  REGISTRY_CHECKED=true
}

# Only when the build did not push it itself.
push_image() {
  [ "$BUILD_PUSHED" = false ] || return 0
  log "Push $IMAGE"
  docker push "$IMAGE"
  if [ "$DIRTY" = false ]; then
    docker push "${IMAGE_NAME}:latest"
  fi
}

# Runs on the VPS. Everything it needs arrives as environment variables set on
# the ssh command line (see remote_deploy), so this heredoc is quoted and
# nothing in it expands locally.
#
# Every command that could read stdin gets </dev/null: bash reads this script
# from stdin, so a child that reads it (docker compose exec and run do, even
# with -T) would swallow the rest of the script and end it early with status 0.
read -r -d '' REMOTE_SCRIPT <<'REMOTE' || true
set -euo pipefail

cd "$COMPOSE_DIR"
export ASAMBLEAS_IMAGE="$IMAGE"

# Each step says how long the remote side has run when it starts.
step() {
  printf '== %s (+%ds) ==\n' "$1" "$SECONDS"
}

wait_healthy() {
  local service="$1" seconds="$2" container_id status=missing
  container_id="$(docker compose ps -q "$service" </dev/null 2>/dev/null || true)"
  if [ -z "$container_id" ]; then
    echo "ERROR: no container for $service" >&2
    return 1
  fi
  for _ in $(seq 1 $((seconds / 3))); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$container_id" 2>/dev/null || echo missing)"
    case "$status" in
      healthy) return 0 ;;
      no-healthcheck | missing) break ;;
    esac
    sleep 3
  done
  echo "ERROR: $service is $status" >&2
  return 1
}

# The image a container runs, by digest when the registry gave one, so a tag
# pushed again later cannot change what a rollback brings back.
pinned_image_of() {
  local container_id="$1" image_id ref digest
  image_id="$(docker inspect --format '{{.Image}}' "$container_id")"
  ref="$(docker inspect --format '{{.Config.Image}}' "$container_id")"
  digest="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" 2>/dev/null | grep -m1 -F "${IMAGE_NAME}@" || true)"
  printf '%s\n' "${digest:-$ref}"
}

psql_app_db() {
  docker compose exec -T "$POSTGRES_SERVICE" psql -X -A -t -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" -c "$1" </dev/null 2>/dev/null | tr -d '\r'
}

# How many migrations the database records; empty when it cannot tell (first
# deploy, before drizzle's schema exists).
applied_migrations() {
  psql_app_db 'SELECT count(*) FROM drizzle.__drizzle_migrations' || true
}

persist_image() {
  local line="ASAMBLEAS_IMAGE=$1" tmp
  if [ -f .env ] && grep -q '^ASAMBLEAS_IMAGE=' .env; then
    tmp="$(mktemp)"
    sed "s|^ASAMBLEAS_IMAGE=.*|$line|" .env >"$tmp"
    cat "$tmp" >.env
    rm -f "$tmp"
  else
    # Never glue the line onto another project's last key.
    if [ -s .env ] && [ -n "$(tail -c1 .env)" ]; then
      printf '\n' >>.env
    fi
    printf '%s\n' "$line" >>.env
  fi
  echo "    $line"
}

step "Check host data directories"
# Created by the deploy user: left to Docker, a missing bind source is created
# as root and the app (uid $APP_UID) cannot write to it.
mkdir -p "$REMOTE_DIR/data/exports" "$REMOTE_DIR/data/uploads"
for dir in "$REMOTE_DIR/data/exports" "$REMOTE_DIR/data/uploads"; do
  owner="$(stat -c %u "$dir")"
  if [ "$owner" != "$APP_UID" ]; then
    echo "ERROR: $dir belongs to uid $owner; the app runs as uid $APP_UID and could not write PDFs there" >&2
    exit 1
  fi
done

# Whether this Compose can recreate the app and wait for it in one call
# (`up --wait-timeout`, Compose 2.17), asked now, before anything is dumped
# or migrated: an older one polls the healthcheck as before.
UP_WAIT=false
up_help="$(docker compose up --help </dev/null 2>/dev/null || true)"
if [[ "$up_help" == *--wait-timeout* ]]; then
  UP_WAIT=true
else
  echo "    docker compose up has no --wait-timeout: the app's health is polled instead"
fi

step "Check PostgreSQL"
# The database is shared by every project: never recreate it from here.
if [ -z "$(docker compose ps -q --status running "$POSTGRES_SERVICE" </dev/null 2>/dev/null || true)" ]; then
  echo "    not running, starting it"
  docker compose up -d --no-recreate "$POSTGRES_SERVICE" </dev/null
fi
wait_healthy "$POSTGRES_SERVICE" 60
echo "    healthy"

step "Save current app image for rollback"
current_id="$(docker compose ps -q "$APP_SERVICE" </dev/null 2>/dev/null || true)"
if [ -z "$current_id" ]; then
  echo "    no app container yet"
elif [ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$current_id")" = healthy ]; then
  pinned_image_of "$current_id" >"$ROLLBACK_IMAGE_FILE"
  echo "    $(cat "$ROLLBACK_IMAGE_FILE")"
else
  # A failed deploy left a broken container: keep the last good image.
  echo "    current app is not healthy, keeping $(cat "$ROLLBACK_IMAGE_FILE" 2>/dev/null || echo 'no saved image')"
fi

step "Pull image"
# Tags are never reused: dirty builds carry a timestamp, and neither CI nor
# deploy.sh pushes a tag GHCR already has (deploy.sh deploys that image
# instead). So pull only when the VPS does not have it yet.
docker compose pull --policy missing "$APP_SERVICE" </dev/null

step "Check for an assembly in session"
# Checked again: verify and the build may have taken long enough for one to
# open since the operator was asked. A failed query only goes on, as there.
if [ "$ALLOW_IN_SESSION" = true ]; then
  echo "    allowed by the operator"
else
  in_session="$(psql_app_db "$SESSION_QUERY" || true)"
  if [ -n "$in_session" ]; then
    echo "ERROR: an assembly entered session during the build ($(sed 's/^\([0-9]*\) /\1.ª /' <<<"$in_session" | paste -sd ',' | sed 's/,/, /g')); nothing was migrated. Run the deploy again to confirm" >&2
    exit 1
  fi
  echo "    none"
fi

step "Dump the database before migrating"
# A migration that succeeds but transforms data wrongly cannot be undone, and
# the cluster-wide pg_dumpall runs only once a day: no dump, no deploy.
# Retention only ever touches this script's own files: the directory is shared
# with the daily dump and with manual copies.
mkdir -p "$DUMP_DIR"
# Left by a dump cut short (a dropped connection, Ctrl-C): never a usable one.
find "$DUMP_DIR" -maxdepth 1 -type f -name "${DB_NAME}-predeploy-*.dump.partial" -delete
dump_file="$DUMP_DIR/${DB_NAME}-predeploy-$(date -u +%Y%m%d-%H%M%S).dump"
if ! (umask 077 && docker compose exec -T "$POSTGRES_SERVICE" pg_dump -U "$DB_USER" -Fc "$DB_NAME" </dev/null >"$dump_file.partial") ||
  [ ! -s "$dump_file.partial" ]; then
  rm -f "$dump_file.partial"
  echo "ERROR: pg_dump of $DB_NAME failed; nothing was migrated" >&2
  exit 1
fi
mv "$dump_file.partial" "$dump_file"
echo "    $dump_file ($(du -h "$dump_file" | cut -f1))"
if [[ "$DUMP_RETENTION" =~ ^[0-9]+$ ]] && [ "$DUMP_RETENTION" -ge 1 ]; then
  removed=0
  # The UTC timestamp in the name sorts by date.
  while read -r old_dump; do
    [ -n "$old_dump" ] || continue
    rm -f "$old_dump"
    removed=$((removed + 1))
  done < <(find "$DUMP_DIR" -maxdepth 1 -type f -name "${DB_NAME}-predeploy-*.dump" | sort -r | tail -n +$((DUMP_RETENTION + 1)))
  echo "    kept the last $DUMP_RETENTION, removed $removed"
fi

step "Apply database migrations"
migrations_before="$(applied_migrations)"
docker compose run -T --rm --no-deps "$APP_SERVICE" /app/ops/migrate.mjs </dev/null

if [ "$RUN_SEED" = true ]; then
  step "Seed roles and permissions"
  docker compose run -T --rm --no-deps "$APP_SERVICE" /app/ops/seed.mjs </dev/null
fi

step "Recreate app container and wait for it to be healthy"
# `up --wait` returns as soon as the healthcheck passes (every second while
# the app starts, Dockerfile HEALTHCHECK) instead of the next 3 s poll. Its
# failure, like a container that could not even be created, takes the same
# way out as an unhealthy one: logs, the dump and how to roll back.
app_healthy=false
if [ "$UP_WAIT" = true ]; then
  if docker compose up -d --no-deps --wait --wait-timeout 120 "$APP_SERVICE" </dev/null; then
    app_healthy=true
  fi
elif docker compose up -d --no-deps "$APP_SERVICE" </dev/null && wait_healthy "$APP_SERVICE" 120; then
  app_healthy=true
fi
if [ "$app_healthy" != true ]; then
  echo "Last logs:" >&2
  docker compose logs --tail 80 "$APP_SERVICE" </dev/null >&2 || true
  # rollback.sh refuses an image older than the database's migrations, so
  # say which way out applies, with the dump this deploy just wrote.
  migrations_after="$(applied_migrations)"
  echo "Pre-deploy dump: $dump_file" >&2
  if [[ "$migrations_before" =~ ^[0-9]+$ ]] && [[ "$migrations_after" =~ ^[0-9]+$ ]]; then
    if [ "$migrations_after" -le "$migrations_before" ]; then
      echo "This deploy applied no migration. Roll back with: bash ./scripts/rollback.sh" >&2
    else
      echo "This deploy applied $((migrations_after - migrations_before)) migration(s), so bash ./scripts/rollback.sh refuses: restore $dump_file first (DEPLOYMENT.md, Restaurar), then roll back; or bash ./scripts/rollback.sh --force if the previous release works with them" >&2
    fi
  else
    echo "Roll back with: bash ./scripts/rollback.sh. If this deploy applied migrations it refuses: restore $dump_file first (DEPLOYMENT.md, Restaurar), or pass --force if the previous release works with them" >&2
  fi
  exit 1
fi
echo "    healthy"

step "Persist ASAMBLEAS_IMAGE in .env"
# Without it a later bare `docker compose up -d` (another project's deploy, a
# manual restart) would fall back to a stale ':latest'. Written only once the
# app is healthy, so that `up -d` after a failed deploy brings back the last
# good image.
persist_image "$IMAGE"

# The hardening lives in the VPS's own compose, edited by hand (DEPLOYMENT.md,
# «Endurecimiento del contenedor»), so the deploy says when the app runs
# without it; only a warning, the app is already up and healthy.
app_container="$(docker compose ps -q "$APP_SERVICE" </dev/null 2>/dev/null || true)"
hardening="$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}|{{.HostConfig.CapDrop}}|{{.HostConfig.PidsLimit}}|{{.HostConfig.SecurityOpt}}' "$app_container" </dev/null 2>/dev/null || true)"
IFS='|' read -r ro_rootfs cap_drop pids_limit security_opt <<<"$hardening" || true
if [ "$ro_rootfs" != true ] || [[ " ${cap_drop//[][]/} " != *" ALL "* ]] || ! [[ "$pids_limit" =~ ^[1-9][0-9]*$ ]] || [[ "$security_opt" != *no-new-privileges* ]]; then
  echo "WARNING: $APP_SERVICE runs without the hardening (read-only: ${ro_rootfs:-?}, cap_drop: ${cap_drop:-?}, pids: ${pids_limit:-?}, security_opt: ${security_opt:-?}); see DEPLOYMENT.md, «Endurecimiento del contenedor»" >&2
fi

services="$(docker compose config --services </dev/null)"
if grep -qx "$NGINX_SERVICE" <<<"$services"; then
  step "Reload NGINX"
  docker compose exec -T "$NGINX_SERVICE" nginx -t </dev/null
  docker compose exec -T "$NGINX_SERVICE" nginx -s reload </dev/null
fi

if [[ "$IMAGE_RETENTION" =~ ^[0-9]+$ ]] && [ "$IMAGE_RETENTION" -ge 1 ]; then
  step "Remove old app images"
  keep_ids=" $(docker image inspect --format '{{.Id}}' "$IMAGE" 2>/dev/null || true) "
  if [ -s "$ROLLBACK_IMAGE_FILE" ]; then
    keep_ids+=" $(docker image inspect --format '{{.Id}}' "$(cat "$ROLLBACK_IMAGE_FILE")" 2>/dev/null || true) "
  fi
  kept=0
  removed=0
  # Newest first, sorted here: the containerd image store does not list them
  # in creation order. One ID can carry several tags.
  while read -r id; do
    [ -n "$id" ] || continue
    full_id="$(docker image inspect --format '{{.Id}}' "$id")"
    if [[ "$keep_ids" == *" $full_id "* ]] || [ "$kept" -lt "$IMAGE_RETENTION" ]; then
      kept=$((kept + 1))
      continue
    fi
    if docker image rm -f "$id" >/dev/null 2>&1; then
      removed=$((removed + 1))
    fi
  done < <(docker image ls "$IMAGE_NAME" --format '{{.CreatedAt}}|{{.ID}}' | sort -r | cut -d'|' -f2 | awk '!seen[$0]++')
  echo "    kept $kept, removed $removed"
fi

echo "    the VPS took ${SECONDS}s"
echo "== Remote deploy done =="
REMOTE

remote_deploy() {
  local remote_env
  remote_env="$(printf '%q=%q ' \
    COMPOSE_DIR "$COMPOSE_DIR" \
    REMOTE_DIR "$REMOTE_DIR" \
    IMAGE "$IMAGE" \
    IMAGE_NAME "$IMAGE_NAME" \
    APP_SERVICE "$COMPOSE_APP_SERVICE" \
    POSTGRES_SERVICE "$COMPOSE_POSTGRES_SERVICE" \
    NGINX_SERVICE "$COMPOSE_NGINX_SERVICE" \
    ROLLBACK_IMAGE_FILE "$ROLLBACK_IMAGE_FILE" \
    IMAGE_RETENTION "$DEPLOY_IMAGE_RETENTION" \
    APP_UID "$APP_UID" \
    DB_NAME "$DEPLOY_DB_NAME" \
    DB_USER "$DEPLOY_DB_USER" \
    DUMP_DIR "$DEPLOY_DUMP_DIR" \
    DUMP_RETENTION "$DEPLOY_DUMP_RETENTION" \
    SESSION_QUERY "$IN_SESSION_QUERY" \
    ALLOW_IN_SESSION "$ALLOW_IN_SESSION" \
    RUN_SEED "$RUN_SEED")"
  # The remote side must say it finished: a script cut short (a swallowed
  # stdin, a dropped connection) cannot pass for a successful deploy.
  local output_marker="== Remote deploy done =="
  local status=0
  local log_file
  log_file="$(mktemp)"
  "$SSH_BIN" "$VPS_HOST" "env ${remote_env}bash -se" <<<"$REMOTE_SCRIPT" | tee "$log_file" || status=$?
  if [ "$status" -ne 0 ]; then
    rm -f "$log_file"
    exit "$status"
  fi
  if ! grep -qxF "$output_marker" "$log_file"; then
    rm -f "$log_file"
    printf 'ERROR: the remote deploy stopped before its last step\n' >&2
    exit 1
  fi
  rm -f "$log_file"
}

RUN_SEED=false
ALLOW_DIRTY=false
BUILD_LOCAL=false
for arg in "$@"; do
  case "$arg" in
    --build) BUILD_LOCAL=true ;;
    --seed) RUN_SEED=true ;;
    --allow-dirty) ALLOW_DIRTY=true ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf 'ERROR: unknown argument: %s\n' "$arg" >&2
      usage >&2
      exit 1
      ;;
  esac
done

load_env_file ".env"

: "${VPS_HOST:?ERROR: VPS_HOST is required}"
: "${COMPOSE_DIR:?ERROR: COMPOSE_DIR is required (the shared root compose directory)}"

require_command docker
require_command git
resolve_ssh_bin

REMOTE_DIR="${REMOTE_DIR:-${COMPOSE_DIR}/asambleas}"
IMAGE_NAME="${IMAGE_NAME:-ghcr.io/creup-dev/asambleas}"
DIRTY=false
if [ -n "$(git status --porcelain)" ]; then
  DIRTY=true
fi
# Whether the image to deploy was named (a redeploy), rather than worked out
# from the tree.
IMAGE_GIVEN=false
if [ -n "${IMAGE:-}" ] || [ -n "${IMAGE_TAG:-}" ]; then
  IMAGE_GIVEN=true
fi
if [ -z "${IMAGE_TAG:-}" ]; then
  # Exactly the commit's first 8 characters, as CI's image job tags it
  # (`${GITHUB_SHA::8}`): `git rev-parse --short` grows when a prefix is
  # ambiguous, which a full clone and CI's shallow one would not agree on.
  head_sha="$(git rev-parse HEAD)"
  IMAGE_TAG="${head_sha:0:8}"
  if [ "$DIRTY" = true ]; then
    # Unique per build: a reused tag would change under the rollback file.
    IMAGE_TAG="${IMAGE_TAG}-dirty-$(date -u +%Y%m%d%H%M%S)"
  fi
fi
IMAGE="${IMAGE:-${IMAGE_NAME}:${IMAGE_TAG}}"
DOCKER_PLATFORM="${DOCKER_PLATFORM:-linux/amd64}"
COMPOSE_APP_SERVICE="${COMPOSE_APP_SERVICE:-asambleas-app}"
COMPOSE_POSTGRES_SERVICE="${COMPOSE_POSTGRES_SERVICE:-postgresql}"
COMPOSE_NGINX_SERVICE="${COMPOSE_NGINX_SERVICE:-nginx}"
DEPLOY_IMAGE_RETENTION="${DEPLOY_IMAGE_RETENTION:-2}"
DEPLOY_DB_NAME="${DEPLOY_DB_NAME:-asambleas}"
DEPLOY_DB_USER="${DEPLOY_DB_USER:-asambleas}"
# Pre-migration dumps, relative to COMPOSE_DIR (restic takes backups/ off the VPS).
DEPLOY_DUMP_DIR="${DEPLOY_DUMP_DIR:-backups/db}"
DEPLOY_DUMP_RETENTION="${DEPLOY_DUMP_RETENTION:-10}"
ROLLBACK_IMAGE_FILE="${ROLLBACK_IMAGE_FILE:-.last_asambleas_image}"
# The uid the image runs as (Dockerfile USER).
APP_UID="${APP_UID:-1000}"
# The local .env keeps NUXT_SITE_URL on localhost for development.
BUILD_SITE_URL="${NUXT_DEPLOY_SITE_URL:-https://asambleas.creup.es}"

case "$BUILD_SITE_URL" in
  https://*) ;;
  *)
    printf 'ERROR: NUXT_DEPLOY_SITE_URL must be the public https origin, got %s\n' "$BUILD_SITE_URL" >&2
    exit 1
    ;;
esac

CI_REPOSITORY="${CI_REPOSITORY:-CREUP-DEV/asambleas}"
DEPLOY_IMAGE_WAIT="${DEPLOY_IMAGE_WAIT:-900}"
if ! [[ "$DEPLOY_IMAGE_WAIT" =~ ^[0-9]+$ ]]; then
  printf 'ERROR: DEPLOY_IMAGE_WAIT must be a whole number of seconds, got %s\n' "$DEPLOY_IMAGE_WAIT" >&2
  exit 1
fi
if [ -n "${DEPLOY_SKIP_BUILD:-}" ]; then
  printf 'WARNING: DEPLOY_SKIP_BUILD is no longer read: deploying CI'"'"'s image is the default, --build builds here\n' >&2
fi
# Building a tree with uncommitted changes (another session's half-done work,
# say) must be a decision: the -dirty-<date> tag keeps it apart for rollbacks.
# CI builds commits, never this tree's uncommitted changes, so --allow-dirty
# builds here.
if [ "$ALLOW_DIRTY" = true ]; then
  BUILD_LOCAL=true
fi
if [ "$DIRTY" = true ] && [ "$IMAGE_GIVEN" = false ]; then
  if [ "$ALLOW_DIRTY" != true ]; then
    printf 'ERROR: uncommitted changes (git status): CI'"'"'s image is the commit, not this tree. Commit and push them, or pass --allow-dirty to build them here as %s\n' "$IMAGE" >&2
    exit 1
  fi
  printf 'WARNING: uncommitted changes; building them here as %s\n' "$IMAGE" >&2
fi
# CI's image is the commit's, so the default deploy needs that commit on
# origin/main; told before verify, not after minutes of it.
if [ "$BUILD_LOCAL" = false ] && [ "$IMAGE_GIVEN" = false ]; then
  require_command curl
  if ! git fetch --quiet origin main </dev/null; then
    printf 'WARNING: git fetch origin main failed; checking against the origin/main this clone last saw\n' >&2
  fi
  if ! git merge-base --is-ancestor HEAD origin/main 2>/dev/null; then
    printf 'ERROR: %s is not on origin/main, so CI never builds it: push it to main first, or build it here with --build\n' "${head_sha:0:8}" >&2
    exit 1
  fi
fi

confirm_no_session

log "Preflight checks"
check_google_accounts
check_internal_closed

VERIFY=true
if [ "${DEPLOY_SKIP_VERIFY:-}" = 1 ]; then
  printf 'WARNING: DEPLOY_SKIP_VERIFY=1: lint, format, types, i18n and tests not run\n' >&2
  VERIFY=false
elif already_verified; then
  log "Verify: skipped, pnpm verify already passed on this exact tree (DEPLOY_REVERIFY=1 runs it again)"
  VERIFY=false
fi

verify() {
  log "Verify: pnpm verify"
  if ! run_verify; then
    printf 'ERROR: pnpm verify failed; nothing was pushed nor deployed\n' >&2
    exit 1
  fi
}

trap stop_build EXIT

# Before both paths: a local build pushes, and the default asks GHCR for an
# image of a package that may be private.
if [ -n "${GHCR_USERNAME:-}" ] && [ -n "${GHCR_TOKEN:-}" ]; then
  log "GHCR login"
  printf '%s\n' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USERNAME" --password-stdin
fi

if [ "$BUILD_LOCAL" = true ]; then
  check_tag_unused
fi

if [ "$BUILD_LOCAL" = false ] || [ "$USE_REGISTRY_IMAGE" = true ]; then
  log "No build here: deploy $IMAGE from GHCR"
  # Verify runs while CI builds the image: right after the push CI usually
  # is still at it, so a missing image only warns now and is waited for after.
  if [ "$VERIFY" = true ]; then
    check_registry_image warn
    verify
  fi
  wait_for_ci_image
else
  if [ "$VERIFY" = true ] && [ "${DEPLOY_BUILD_AFTER_VERIFY:-}" = 1 ]; then
    verify
    VERIFY=false
  fi
  start_base_check
  if [ "$VERIFY" = true ]; then
    start_build keep
    verify
  else
    start_build push
  fi
  finish_build
  report_base_check
  push_image
fi

log "Deploy to $VPS_HOST:$COMPOSE_DIR (seed: $RUN_SEED)"
remote_deploy

log "Check /api/internal/ from outside"
check_internal_closed

printf 'Deploy finished successfully in %s: %s\n' "$(elapsed)" "$IMAGE"
