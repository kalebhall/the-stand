#!/usr/bin/env bash
set -euo pipefail

# Installed root-owned as /usr/local/sbin/the-stand-deploy on both app servers.
# The workflow checks this marker before invoking the helper.
DEPLOY_SCRIPT_API=2
readonly DEPLOY_SCRIPT_API

APP_DIR=/opt/the-stand/app
LOCK_FILE=/run/the-stand-deploy/deploy.lock

usage() {
  cat >&2 <<'EOF'
Usage:
  deploy.sh main <tested-commit-sha>
  deploy.sh release <version-tag> <tested-commit-sha>

Deploys only the exact commit that passed CI. Run as root.
EOF
  exit 2
}

fail() {
  printf 'Deployment refused: %s\n' "$*" >&2
  exit 1
}

[[ "$EUID" -eq 0 ]] || fail 'must run as root'
[[ -d "$APP_DIR/.git" ]] || fail "missing application checkout: $APP_DIR"

mode=${1:-}
case "$mode" in
  main)
    [[ "$#" -eq 2 ]] || usage
    target_sha=${2,,}
    [[ "$target_sha" =~ ^[0-9a-f]{40}$ ]] || fail 'commit SHA must be 40 hexadecimal characters'
    fetch_ref='+refs/heads/main:refs/remotes/origin/main'
    ;;
  release)
    [[ "$#" -eq 3 ]] || usage
    target_tag=$2
    target_sha=${3,,}
    [[ "$target_tag" =~ ^v[0-9][0-9A-Za-z.+-]*$ ]] || fail 'release tag has an invalid format'
    [[ "$target_sha" =~ ^[0-9a-f]{40}$ ]] || fail 'commit SHA must be 40 hexadecimal characters'
    fetch_ref="refs/tags/${target_tag}:refs/tags/${target_tag}"
    ;;
  *) usage ;;
esac

install -d -o root -g root -m 0755 "${LOCK_FILE%/*}"
exec 9>"$LOCK_FILE"
flock -n 9 || fail 'another deployment is running'

as_app() {
  runuser -u the-stand -- "$@"
}

# Fetch only the ref associated with the successful CI run.
as_app git -C "$APP_DIR" fetch --no-tags origin "$fetch_ref"
if [[ "$mode" == main ]]; then
  main_sha=$(as_app git -C "$APP_DIR" rev-parse refs/remotes/origin/main)
  [[ "$target_sha" == "$main_sha" ]] \
    || fail 'origin/main has advanced since this CI run; refusing to deploy a stale commit'
else
  resolved_sha=$(as_app git -C "$APP_DIR" rev-parse "refs/tags/${target_tag}^{commit}")
  [[ "$resolved_sha" == "$target_sha" ]] \
    || fail "tag $target_tag resolves to a different commit than the one tested by CI"
  as_app git -C "$APP_DIR" fetch --no-tags origin '+refs/heads/main:refs/remotes/origin/main'
  as_app git -C "$APP_DIR" merge-base --is-ancestor "$target_sha" refs/remotes/origin/main \
    || fail 'release commit is not on main'
  as_app git -C "$APP_DIR" merge-base --is-ancestor HEAD "$target_sha" \
    || fail 'release would move production backwards or to a divergent commit'
  [[ -x /usr/local/bin/the-stand-backup.sh ]] || fail 'production backup helper is missing'
fi

status=$(as_app git -C "$APP_DIR" status --porcelain --untracked-files=all -- . \
  ':(exclude).deployed-main-sha' ':(exclude).deployed-release-sha')
[[ -z "$status" ]] || fail 'application checkout has local changes; inspect them before deploying'

if [[ -x /usr/local/bin/the-stand-backup.sh ]]; then
  /usr/local/bin/the-stand-backup.sh
fi

as_app git -C "$APP_DIR" checkout --detach "$target_sha"
as_app npm --prefix "$APP_DIR" ci
as_app npm --prefix "$APP_DIR" --workspace @the-stand/web run db:migrate
as_app rm -rf -- "$APP_DIR/apps/web/.next"
as_app npm --prefix "$APP_DIR" --workspace @the-stand/web run build

systemctl restart the-stand
systemctl restart the-stand-worker
systemctl is-active --quiet the-stand || fail 'web service did not become active'
systemctl is-active --quiet the-stand-worker || fail 'worker service did not become active'
# An active systemd service may not be listening yet. Retry connection
# refusals and transient HTTP errors, but cap both retries and request time.
curl --fail --silent --show-error --max-time 5 --retry 10 --retry-delay 2 --retry-max-time 25 --retry-connrefused http://127.0.0.1:3000/health >/dev/null \
  || fail 'health check failed after restart; inspect the-stand service logs'

marker="$APP_DIR/.deployed-${mode}-sha"
printf '%s\n' "$target_sha" | as_app tee "$marker" >/dev/null
printf 'Deployed %s at %s\n' "$mode" "$target_sha"
