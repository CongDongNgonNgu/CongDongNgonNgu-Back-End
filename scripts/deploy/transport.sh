#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$APPROVED_SHA" =~ ^[0-9a-f]{40}$ ]]
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ && "$GITHUB_RUN_ATTEMPT" =~ ^[0-9]+$ ]]
[[ "$CDNN_SSH_USER" == cdnn-deploy && "$CDNN_SSH_HOST" == 103.173.226.189 ]]
test "$(git rev-parse HEAD)" = "$APPROVED_SHA"
# No runtime environment files may enter the archive.
if git ls-tree -r --name-only "$APPROVED_SHA" | grep -E '(^|/)\.env($|\.)' | grep -vE '(^|/)\.env\.example$'; then
  echo 'Tracked environment file rejected' >&2; exit 1
fi
scratch=$(mktemp -d)
trap 'rm -f -- "$scratch/key" "$scratch/known_hosts" "$scratch/source.tar"; rmdir -- "$scratch"' EXIT
printf '%s\n' "$CDNN_SSH_PRIVATE_KEY" > "$scratch/key"
printf '%s\n' "$CDNN_KNOWN_HOSTS" > "$scratch/known_hosts"
unset CDNN_SSH_PRIVATE_KEY CDNN_KNOWN_HOSTS
ssh-keygen -F "$CDNN_SSH_HOST" -f "$scratch/known_hosts" > /dev/null
options=(-i "$scratch/key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o "UserKnownHostsFile=$scratch/known_hosts")
target="$CDNN_SSH_USER@$CDNN_SSH_HOST"
release="/var/www/congdongngonngu/backend/.releases/$APPROVED_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
git archive --format=tar "$APPROVED_SHA" > "$scratch/source.tar"
digest=$(sha256sum "$scratch/source.tar" | cut -d ' ' -f 1)
# Stream the archive and hold the same app lock from staging through activation.
base=${release%/.releases/*}
read -r -d '' remote <<'REMOTE' || true
set -euo pipefail
umask 077
base=$1
release=$2
digest=$3
sha=$4
run=$5
profile=$6
test "$(id -un)" = cdnn-deploy
test "$(realpath -e "$base")" = "$base"
test ! -L "$base/.deploy.lock"
exec 9> "$base/.deploy.lock"
flock -n 9
mkdir -p "$base/.releases"
test "$(realpath -e "$base/.releases")" = "$base/.releases"
mkdir "$release"
cd "$release"
touch .retention-staging
cat > source.tar
echo "$digest  source.tar" | sha256sum -c -
tar -xf source.tar
rm source.tar
echo "$sha" > .source-sha
export CDNN_TRANSPORT_LOCKED=1
exec bash scripts/deploy/release.sh "$sha" "$run" "$profile"
REMOTE
# Construct the remote command locally from the fixed program and validated arguments.
printf -v remote_command "bash -c '%s' bash '%s' '%s' '%s' '%s' '%s' '%s'" \
  "$remote" "$base" "$release" "$digest" "$APPROVED_SHA" "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" "${profile:-production}"
# The fixed remote program and validated arguments must expand on the runner.
# shellcheck disable=SC2029
ssh "${options[@]}" "$target" "$remote_command" < "$scratch/source.tar"
