#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$GITHUB_EVENT_NAME" == workflow_dispatch && "$GITHUB_REF" == refs/heads/main ]]
[[ "$GITHUB_REPOSITORY" == CongDongNgonNgu/CongDongNgonNgu-Back-End ]]
[[ "$TEST_ACTION" == start || "$TEST_ACTION" == stop ]]
[[ "$TEST_SOURCE_SHA" =~ ^[a-f0-9]{40}$ && "$TEST_RUN" =~ ^[1-9][0-9]*-[1-9][0-9]*$ ]]
[[ "$CDNN_SSH_USER" == cdnn-deploy && "$CDNN_SSH_HOST" == 103.173.226.189 ]]
if [[ "$TEST_ACTION" == start ]]; then
 [[ "$TEST_RUN" == "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" && "$TEST_BUNDLE_SHA256" =~ ^[a-f0-9]{64}$ && -f "$TEST_BUNDLE" && ! -L "$TEST_BUNDLE" ]]
fi
scratch=$(mktemp -d)
cleanup_local() { rm -f -- "$scratch/key" "$scratch/known_hosts"; rmdir -- "$scratch"; }
trap cleanup_local EXIT
printf '%s\n' "$CDNN_SSH_PRIVATE_KEY" > "$scratch/key"
printf '%s\n' "$CDNN_KNOWN_HOSTS" > "$scratch/known_hosts"
unset CDNN_SSH_PRIVATE_KEY CDNN_KNOWN_HOSTS
ssh-keygen -F "$CDNN_SSH_HOST" -f "$scratch/known_hosts" > /dev/null
options=(-i "$scratch/key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o "UserKnownHostsFile=$scratch/known_hosts")
target="$CDNN_SSH_USER@$CDNN_SSH_HOST"
base=/var/www/congdongngonngu/backend/.phase30-test
stage="$base/releases/$TEST_SOURCE_SHA-$TEST_RUN"
stop_stage() {
 timeout --kill-after=5s 40s ssh "${options[@]}" "$target" "bash -seu -- stop $TEST_SOURCE_SHA $TEST_RUN" < scripts/deploy/phase30-test-unit.sh
}
if [[ "$TEST_ACTION" == stop ]]; then stop_stage; exit; fi
# Remote arguments have fixed validated grammars. No private values enter commands.
timeout --kill-after=2s 30s ssh "${options[@]}" "$target" "bash -seu -- $TEST_SOURCE_SHA $TEST_RUN" <<'REMOTE'
umask 077
test "$(id -un)" = cdnn-deploy
project=/var/www/congdongngonngu/backend
test "$(realpath -e "$project")" = "$project"
test -d "$project"
test -w "$project"
# Read only this project's known Nginx candidates and delegated-command listings.
# Never dump nginx -T, private configuration contents or other virtual hosts.
python3 -I - <<'ROUTE_METADATA'
import json,os,pathlib,re,subprocess
records=[]
for raw in ['/etc/nginx/sites-enabled/congdongngonngu.vn','/etc/nginx/sites-enabled/congdongngonngu','/etc/nginx/sites-enabled/congdongngonngu.conf','/etc/nginx/conf.d/congdongngonngu.conf']:
 p=pathlib.Path(raw);record={'path':raw,'exists':p.exists()}
 if p.exists():
  q=p.resolve();safe=q.parent in [pathlib.Path('/etc/nginx/sites-available'),pathlib.Path('/etc/nginx/sites-enabled'),pathlib.Path('/etc/nginx/conf.d')] and q.name.startswith('congdongngonngu')
  record.update(readable=safe and os.access(q,os.R_OK),writable=safe and os.access(q,os.W_OK))
  if record['readable']:
   try:
    with q.open('rb') as source:data=source.read(65537)
    if len(data)<=65536:
     text=data.decode('utf-8');names=set(' '.join(re.findall(r'(?m)^\s*server_name\s+([^;]+);',text)).split())
     record['projectOnlyServerNames']=bool(names) and names<={'congdongngonngu.vn','www.congdongngonngu.vn','api.congdongngonngu.vn'}
     record['projectIncludes']=sorted(set(re.findall(r'include\s+(/var/www/congdongngonngu/[A-Za-z0-9_./*\-]+)\s*;',text)))
   except (OSError,UnicodeError):record['readable']=False
 records.append(record)
def listed(args):
 try:return 'ALLOWED_CANDIDATE_ONLY' if subprocess.run(['/usr/bin/sudo','-n','-l','--']+args,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=3,env={'PATH':'/usr/sbin:/usr/bin:/bin','LC_ALL':'C'}).returncode==0 else 'DENIED_OR_UNAVAILABLE'
 except (OSError,subprocess.TimeoutExpired):return 'DENIED_OR_UNAVAILABLE'
print(json.dumps({'projectTestRouting':records,'nginxConfigTestPermission':listed(['/usr/sbin/nginx','-t']),'nginxReloadPermission':listed(['/usr/bin/systemctl','reload','nginx']),'privilegedCommandExecuted':False,'configurationChanged':False}))
ROUTE_METADATA
base="$project/.phase30-test"
for directory in "$base" "$base/releases"; do
 if [[ ! -e "$directory" && ! -L "$directory" ]]; then mkdir -m 700 "$directory"; fi
 test "$(realpath -e "$directory")" = "$directory"
 test "$(stat -c '%a:%U' "$directory")" = 700:cdnn-deploy
done
config="$project/.env"
if [[ ! -f "$config" || -L "$config" ]] || [[ "$(realpath -e "$config")" != "$config" || "$(stat -c '%a:%U:%h' "$config")" != 600:cdnn-deploy:1 ]]; then
 if [[ -f "$config" && ! -L "$config" && "$(realpath -e "$config")" == "$config" ]]; then
  printf 'VPS_BACKEND_ENV_FILE_METADATA=%s\n' "$(stat -c '%a:%U:%h' "$config")" >&2
 fi
 printf 'VPS_BACKEND_ENV_REQUIRED; noSoftwareStaged=true\n' >&2
 exit 1
fi
stage="$base/releases/$1-$2"
mkdir -m 700 "$stage"
printf 'cdnn-phase30-test:%s:%s\n' "$1" "$2" > "$stage/.test-deploy-owner"
REMOTE
failed_stage() {
 trap - ERR
 stop_stage || printf 'ISOLATED_TEST_TEARDOWN=UNCERTAIN; softwareRetained=true; source=%s; run=%s\n' "$TEST_SOURCE_SHA" "$TEST_RUN" >&2
}
trap failed_stage ERR
timeout --kill-after=5s 120s scp "${options[@]}" "$TEST_BUNDLE" "$target:$stage/bundle.tgz"
timeout --kill-after=5s 60s ssh "${options[@]}" "$target" "python3 -I - $stage/bundle.tgz $stage $TEST_BUNDLE_SHA256" < scripts/deploy/phase30-test-bundle.py
timeout --kill-after=5s 95s ssh "${options[@]}" "$target" "bash -seu -- start $TEST_SOURCE_SHA $TEST_RUN" < scripts/deploy/phase30-test-unit.sh
trap - ERR
