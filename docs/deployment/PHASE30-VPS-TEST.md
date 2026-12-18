# Isolated Phase30 VPS TEST deployment contract

This contract stages a separate TEST API, never restarts or enables media in cdnn-backend. Browser acceptance uses https://congdongngonngu.vn/. CI SSH is deployment transport only.

Shared configuration authority: [Workspace DEC-054](https://github.com/CongDongNgonNgu/CongDongNgonNgu-Workspace/blob/main/state/DECISIONS.md#dec-054---owner-permits-existing-vps-backend-configuration-and-test-database-reuse). Ordinary production source rollout may restart the existing app with media disabled; the isolated TEST workflow never restarts that app.

## Required operator provisioning before activation

- The owner explicitly approved reusing `/var/www/congdongngonngu/backend/.env`, its existing database/JWT/R2 values and four attachment flags. No separate `test.env` is required. The source must be a canonical ordinary single-link mode0600 file owned by cdnn-deploy; the launcher never edits, copies or logs its secrets. Only `.phase30-test/releases` is needed for software staging, mode0700; existing directory ownership stays checked.
- The isolated VPS profile additionally allows exactly the owner's congdongngonngu-production/production/neondb endpoint `ep-summer-bread-aoiy2u7t[-pooler].c-2.ap-southeast-1.aws.neon.tech`, with the existing TLS/connection-option checks. This does not expand the original Render/CI guard. Runtime composition requires the isolated TEST identity before selecting the VPS target; no arbitrary database or normal production activation is accepted. Canonical R2 target and exact-owned fixture/cleanup requirements remain unchanged.
- Configuration is parsed as data after clean Node startup. Only the existing TEST allowlist is projected in memory; unrelated providers, NODE_OPTIONS and loader variables are never forwarded. NODE_ENV=test, PORT4321 and the one website HTTPS origin are fixed independently of the shared file. Source flags stay unchanged. Ordinary NODE_ENV=production startup keeps all attachments disabled, so staging true flags does not activate the unbounded existing app.
- Verify user-systemd delegation and actual cgroup limits; no Docker/root prerequisite is implied. Same-user process resource control is not an OS sandbox or protection against a compromised native executable reading other same-user files.
- Provision only the following location in this project's existing HTTPS server. Check current routes, test nginx config and use the existing scoped reload mechanism; do not alter other virtual hosts or infer root access. Preserve the original config for rollback.

~~~nginx
location /api/v1/ {
    proxy_pass http://127.0.0.1:4321;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_cache off;
    proxy_read_timeout 60s;
    client_max_body_size 4m;
    proxy_cookie_flags cdn_refresh secure httponly samesite=lax;
    proxy_cookie_flags cdn_csrf secure samesite=lax;
}
~~~

This preserves /api/v1/auth cookie paths. Check nginx supports proxy_cookie_flags before applying. Do not put the API behind a different path prefix without explicitly reviewing cookie-path and OAuth callback behavior. Build the isolated frontend release with VITE_API_BASE_URL=https://congdongngonngu.vn/api/v1. Keep the existing API-host backend unchanged. Restore the previous frontend build and remove this exact location on rollback.

`phase30-test-build.sh` builds and extracts the entire application bundle in a secret-free CI job, including pinned Node24.18.1 and its license. No global VPS Node installation is required. Private configuration is parsed after clean startup through an explicit allowlist and the existing compiled environment validator. Do not include NODE_OPTIONS, provider integrations or a copied production env. Systemd grants a genuine invocation identity and enforces the existing resource envelope; private scratch stays under the invocation's software directory. Stop captures existing cgroup counters, verifies the known group is empty and port4321 free, then removes only the exact owner-marked software tree. Ambiguous ownership or shutdown retains software for recovery.

## Required activation evidence

Record exact main commit and latest successful push CI, immutable application/native artifact digests, private staging path, systemd invocation ID, cgroup membership and enforced CPU100%/memory512MiB/swap0/tasks64, loopback listener ownership and TEST health. Initial checks do not prove full video, provider, isolation, resource interference or browser acceptance.

Build dependencies and native artifacts on CI, not the VPS. The deployed ordinary NativeVideoProcessor must verify its normal binaries and notices; do not substitute offline brokers. Keep the source TEST SQL/R2 guard unchanged. Retain all ten checks, processing15s, duration15s, observed worker192MiB and scratch64MiB. No Redis, paid service, numerical waiver or new diagnostic framework.

Before starting any TEST application/background work, reuse the existing SELECT-only migration checksum gate inside the launcher against the very same in-memory connection values passed to the application. A later shared-file edit cannot switch the connection between gate and app startup. The bundle carries only reviewed forward SQL and that gate; it excludes migration runners, down scripts and seeds. A mismatch stops activation without schema changes. The CI synthetic configuration check does not connect to the database.

Stop must verify exact unit/stage ownership, bound graceful shutdown, kill only the owned control group if needed, and prove no residual owned processes/listener before deleting exact owned software. Never remove TEST env, DB/R2 cleanup ownership, fixture metadata, audit records or unrelated releases as software cleanup. Runtime timeout is not a fixture-cleanup proof. Keep artifacts on uncertain shutdown for recovery.
