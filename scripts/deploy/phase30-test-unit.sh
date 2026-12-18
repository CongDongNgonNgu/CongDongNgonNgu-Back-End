#!/usr/bin/env bash
# Deployment transport only. Product acceptance runs through the public website.
set -euo pipefail
umask 077
[[ $# == 3 ]]
mode=$1; sha=$2; run=$3
[[ "$mode" == start || "$mode" == stop ]]
[[ "$sha" =~ ^[a-f0-9]{40}$ && "$run" =~ ^[1-9][0-9]*-[1-9][0-9]*$ ]]
[[ "$(id -un)" == cdnn-deploy ]]
base=/var/www/congdongngonngu/backend/.phase30-test
stage="$base/releases/$sha-$run"
unit=cdnn-phase30-test.service
marker="cdnn-phase30-test:$sha:$run"
uid=$(id -u)
expected_group="/user.slice/user-$uid.slice/user@$uid.service/app.slice/$unit"
for directory in "$base" "$base/releases" "$stage"; do
 [[ "$(realpath -e "$directory")" == "$directory" && "$(stat -c '%a:%U' "$directory")" == 700:cdnn-deploy ]]
done
owner="$stage/.test-deploy-owner"
[[ -f "$owner" && ! -L "$owner" && "$(stat -c '%a:%U:%h' "$owner")" == 600:cdnn-deploy:1 && "$(cat "$owner")" == "$marker" ]]
export XDG_RUNTIME_DIR="/run/user/$uid"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
port_free() { ! ss -H -ltn 'sport = :4321' | grep -q .; }
group_empty() {
 [[ ! -e "/sys/fs/cgroup$expected_group" ]] || grep -Fxq 'populated 0' "/sys/fs/cgroup$expected_group/cgroup.events"
}
resource_snapshot() {
 local name
 for name in memory.current memory.peak memory.events cpu.stat pids.current; do
  if [[ -f "/sys/fs/cgroup$expected_group/$name" ]]; then
   printf 'TEST_CGROUP_%s=' "$name"
   tr '\n' ',' < "/sys/fs/cgroup$expected_group/$name"; printf '\n'
  fi
 done
}
stop_owned() {
 local state description group
 state=$(systemctl --user show "$unit" -p LoadState --value) || return 1
 if [[ "$state" != not-found ]]; then
  description=$(systemctl --user show "$unit" -p Description --value) || return 1
  [[ "$description" == "$marker" ]] || return 1
  group=$(systemctl --user show "$unit" -p ControlGroup --value) || return 1
  [[ -z "$group" || "$group" == "$expected_group" ]] || return 1
  # Capture before stop: systemd may clear its ControlGroup property afterwards.
  resource_snapshot
  timeout --kill-after=2s 20s systemctl --user stop "$unit" || return 1
  state=$(systemctl --user show "$unit" -p LoadState --value) || return 1
  [[ "$state" == not-found || "$(systemctl --user show "$unit" -p MainPID --value)" == 0 ]] || return 1
 fi
 group_empty || return 1
 port_free || return 1
 # Only this invocation's software/TMP tree. Private config and data stay.
 python3 -I - "$base" "$stage" "$marker" <<'PY'
import os,pathlib,shutil,stat,sys
base,stage,marker=sys.argv[1:]
p=pathlib.Path(stage);b=pathlib.Path(base)
assert p.resolve()==p and p.parent==b/'releases' and b.resolve()==b
o=p/'.test-deploy-owner';s=o.lstat()
assert stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1
assert o.read_text().strip()==marker and shutil.rmtree.avoids_symlink_attacks
shutil.rmtree(p)
assert not p.exists()
PY
 local cleanup_status=$?
 [[ "$cleanup_status" == 0 ]] || return 1
 printf 'ISOLATED_TEST_STOP=PASS; softwareRemoved=true; fixtureCleanup=NOT_ASSERTED\n'
}
if [[ "$mode" == stop ]]; then stop_owned; exit; fi
[[ -f "$stage/.source-sha" && "$(cat "$stage/.source-sha")" == "$sha" ]]
[[ "$(systemctl --user show "$unit" -p LoadState --value)" == not-found ]]
group_empty
port_free
config="$base/config/test.env"
node="$stage/runtime/node"
[[ -f "$node" && ! -L "$node" && -x "$node" ]]
[[ "$(env -i PATH=/usr/bin:/bin "$node" -p process.versions.node)" == 24.18.1 ]]
env -i PATH=/usr/bin:/bin "$node" "$stage/scripts/deploy/phase30-test-config.cjs" check "$config" "$stage" "$sha"
timeout --kill-after=2s 30s env -i PATH=/usr/bin:/bin "$node" "$stage/scripts/deploy/phase30-test-config.cjs" gate "$config" "$stage" "$sha"
mkdir -m 700 "$stage/tmp"
failed() {
 trap - ERR
 stop_owned || printf 'ISOLATED_TEST_TEARDOWN=UNCERTAIN; softwareRetained=true\n' >&2
}
trap failed ERR
# Remove startup hooks before Node starts; then allowlist the private configuration.
systemd-run --user --collect --unit="$unit" --slice=app.slice --description="$marker" \
 --property=CPUQuota=100% --property=MemoryMax=512M --property=MemorySwapMax=0 --property=TasksMax=64 \
 --property=RuntimeMaxSec=1800s --property=TimeoutStopSec=10s --property=SendSIGKILL=yes \
 --property=KillMode=control-group --property=NoNewPrivileges=yes --property=WorkingDirectory="$stage" \
 --property=StandardOutput=null --property=StandardError=null \
 --property='UnsetEnvironment=NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT NODE_EXTRA_CA_CERTS NODE_V8_COVERAGE NODE_REDIRECT_WARNINGS OPENSSL_CONF OPENSSL_MODULES' \
 "$node" "$stage/scripts/deploy/phase30-test-config.cjs" run "$config" "$stage" "$sha"
for attempt in $(seq 1 30); do
 if env -i PATH=/usr/bin:/bin "$node" -e 'fetch("http://127.0.0.1:4321/api/v1/health",{signal:AbortSignal.timeout(1000)}).then(async r=>{const b=await r.json();if(r.status!==200||b.success!==true||b.data?.service!=="congdongngonngu-backend"||b.data?.environment!=="test")process.exitCode=1;}).catch(()=>{process.exitCode=1;})'; then break; fi
 [[ "$attempt" != 30 ]]; sleep 1
done
pid=$(systemctl --user show "$unit" -p MainPID --value)
[[ "$pid" =~ ^[1-9][0-9]*$ && "$(readlink -e "/proc/$pid/cwd")" == "$stage" && "$(readlink -e "/proc/$pid/exe")" == "$node" ]]
group=$(systemctl --user show "$unit" -p ControlGroup --value)
[[ "$group" == "$expected_group" && "$(cat "/proc/$pid/cgroup")" == "0::$group" ]]
read -r quota period < "/sys/fs/cgroup$group/cpu.max"
[[ "$quota" =~ ^[1-9][0-9]*$ && "$quota" == "$period" ]]
[[ "$(cat "/sys/fs/cgroup$group/memory.max")" == 536870912 && "$(cat "/sys/fs/cgroup$group/memory.swap.max")" == 0 && "$(cat "/sys/fs/cgroup$group/pids.max")" == 64 ]]
grep -Eq '^NoNewPrivs:[[:space:]]+1$' "/proc/$pid/status"
listeners=$(ss -H -ltnp 'sport = :4321')
[[ "$(wc -l <<< "$listeners")" == 1 && "$listeners" == *127.0.0.1:4321* && "$listeners" == *"pid=$pid,"* ]]
invocation=$(systemctl --user show "$unit" -p InvocationID --value)
[[ "$invocation" =~ ^[a-f0-9]{32}$ ]]
resource_snapshot
trap - ERR
printf 'ISOLATED_TEST_START=PASS; source=%s; run=%s; invocation=%s; resourceCaps=1CPU/512MiB/swap0/tasks64; browserAcceptance=NOT_RUN; osSandbox=NOT_CLAIMED\n' "$sha" "$run" "$invocation"
