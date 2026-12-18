#!/usr/bin/env bash
set -euo pipefail
umask 077
sha=$1
run=$2
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$run" =~ ^[0-9]+-[0-9]+$ ]]
test "$(id -un)" = cdnn-deploy
base=/var/www/congdongngonngu/backend
release="$base/.releases/$sha-$run"
test "$(pwd -P)" = "$release"
test "$(realpath "$base")" = "$base"
test "$(cat .source-sha)" = "$sha"
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
test ! -L "$base/.deploy.lock"
# Transport already holds this descriptor while receiving the archive.
if [[ "${CDNN_TRANSPORT_LOCKED:-}" == 1 ]]; then
  test "$(readlink /proc/self/fd/9)" = "$base/.deploy.lock"
else
  exec 9> "$base/.deploy.lock"
fi
flock -n 9 || { echo 'Application deployment is already running' >&2; exit 1; }
# Preserve the existing real-directory layout used by the accepted OAuth release.
test -d "$base/dist" && test ! -L "$base/dist"
if [[ -L "$base/dist/node_modules" ]]; then test -d "$base/dist/node_modules"; fi
candidate="$base/.cdnn-next-$sha-$run"
rollback="$base/.cdnn-rollback-$sha-$run"
test ! -e "$candidate" && test ! -L "$candidate"
test ! -e "$rollback" && test ! -L "$rollback"
# A previous interrupted activation must be classified before another exchange.
python3 scripts/deploy/retention.py --check --lock-fd 9
export PM2_HOME=/home/cdnn-deploy/.pm2
record() {
  local live_inode
  test ! -L "$base/.deployment-ledger.jsonl"
  live_inode=$(stat -c '%d:%i' "$base/dist")
  printf '{"attempted_sha":"%s","result":"%s","retained_original":"%s","rollback":"%s","live_inode":"%s","backup_inode":"%s","timestamp":"%s"}\n' "$sha" "$1" "$candidate" "$rollback" "$live_inode" "${old_inode:-}" "$(date -u +%FT%TZ)" >> "$base/.deployment-ledger.jsonl"
  node scripts/deploy/release-assets.cjs sync "$base/.deployment-ledger.jsonl" "$base"
}
prune() {
  # Retention is best effort after a durable terminal result; never roll back a
  # healthy deployment because cleanup was deferred.
  cd "$base"
  exec python3 "$release/scripts/deploy/retention.py" --apply --lock-fd 9 --post-deploy-status "$1"
}
before_intent() {
  local status=$?
  trap - EXIT INT TERM
  if [[ ! -e "$release/activation-intent.json" ]]; then
    record failed_before_intent
    prune "$status"
  fi
  exit "$status"
}
trap before_intent EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
node scripts/deploy/release-assets.cjs reserve "$base"
npm ci --include=dev
npm run build
npm audit --omit=dev --audit-level=moderate
# SELECT-only transaction; never apply a migration or import the application here.
env -u DATABASE_URL node --env-file="$base/.env" scripts/deploy/check-migrations.cjs
node scripts/deploy/release-assets.cjs space "$base" "$base/dist" "$release/dist"
ln -s "$release/node_modules" dist/node_modules
node scripts/deploy/release-assets.cjs dependencies "$release/dist/main.js" "$release"
chmod 755 dist
mv -T "$release/dist" "$candidate"
node scripts/deploy/release-assets.cjs dependencies "$candidate/main.js" "$release"
# Probe the actual same-filesystem exchange before any lifecycle action.
mkdir "$release/.exchange-a" "$release/.exchange-b"
python3 scripts/deploy/exchange.py "$release/.exchange-a" "$release/.exchange-b"
python3 scripts/deploy/exchange.py "$release/.exchange-a" "$release/.exchange-b"
rmdir "$release/.exchange-a" "$release/.exchange-b"
old_inode=$(stat -c '%d:%i' "$base/dist")
new_inode=$(stat -c '%d:%i' "$candidate")
node scripts/deploy/runtime-snapshot.cjs capture "$release/runtime.before.json"
verify() {
  for attempt in $(seq 1 12); do
    if node scripts/deploy/runtime-snapshot.cjs restarted "$release/runtime.before.json" && node scripts/deploy/verify.cjs; then return 0; fi
    printf 'Verification retry %s/12\n' "$attempt"
    sleep 5
  done
  return 1
}
recover() {
  local status=$?
  trap - EXIT INT TERM
  if ! node scripts/deploy/runtime-snapshot.cjs recoverable "$release/runtime.before.json"; then
    record rollback_failed
    echo 'Runtime drift: no blind rollback or restart; operator inspection required' >&2
    exit "$status"
  fi
  local live_inode
  test ! -L "$base/.deployment-ledger.jsonl"
  live_inode=$(stat -c '%d:%i' "$base/dist")
  if [[ "$live_inode" == "$old_inode" ]]; then
    if node scripts/deploy/runtime-snapshot.cjs unchanged "$release/runtime.before.json"; then record failed_without_activation; prune "$status"; exit "$status"; fi
    if node scripts/deploy/runtime-snapshot.cjs stopped "$release/runtime.before.json" && pm2 restart cdnn-backend > /dev/null && verify; then record rolled_back; else record rollback_failed; fi
  elif [[ "$live_inode" == "$new_inode" && "$(stat -c '%d:%i' "$candidate")" == "$old_inode" ]]; then
    if pm2 stop cdnn-backend > /dev/null && node scripts/deploy/runtime-snapshot.cjs stopped "$release/runtime.before.json" && python3 scripts/deploy/exchange.py "$base/dist" "$candidate" && pm2 restart cdnn-backend > /dev/null && verify; then record rolled_back; else record rollback_failed; fi
  else
    record rollback_failed
    echo 'Unknown release inode pair; operator inspection required' >&2
  fi
  prune "$status"
  exit "$status"
}
# Durable intent precedes stop/exchange; retain all source, dependencies and old dist.
printf '{"sha":"%s","old_inode":"%s","new_inode":"%s","candidate":"%s"}\n' "$sha" "$old_inode" "$new_inode" "$candidate" > "$release/activation-intent.json"
node scripts/deploy/runtime-snapshot.cjs unchanged "$release/runtime.before.json"
node scripts/deploy/release-assets.cjs sync "$release/activation-intent.json" "$release" "$base"
trap recover EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
pm2 stop cdnn-backend > /dev/null
node scripts/deploy/runtime-snapshot.cjs stopped "$release/runtime.before.json"
python3 scripts/deploy/exchange.py "$base/dist" "$candidate"
test "$(stat -c '%d:%i' "$base/dist")" = "$new_inode"
node scripts/deploy/release-assets.cjs dependencies "$base/dist/main.js" "$release"
pm2 restart cdnn-backend > /dev/null
verify
record verified
trap - EXIT INT TERM
printf 'DEPLOYED_SHA=%s RESULT=verified\n' "$sha"
prune 0
