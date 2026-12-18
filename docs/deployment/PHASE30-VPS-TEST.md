# Isolated Phase30 VPS TEST deployment contract

This contract stages a separate TEST API, never restarts or enables media in cdnn-backend. Browser acceptance uses https://congdongngonngu.vn/. CI SSH is deployment transport only.

## Required operator provisioning before activation

- The transport creates private `.phase30-test/config` and `.phase30-test/releases` directories inside the existing writable `/var/www/congdongngonngu/backend`, mode0700 owned by cdnn-deploy. Existing directories must already match; no chmod of unknown paths. Preprovision `.phase30-test/config/test.env` as an ordinary single-link mode0600 file owned by that user. Absence fails before staging software. No credentials enter Git, build artifacts or action logs.
- Reuse the already approved ep-crimson-grass-azmsfir8 TEST database and canonical R2 target. Never copy the existing production-named application's env wholesale, register ep-summer implicitly, rotate secrets or broaden the exact SQL guard. Keep DATABASE_URL, storage, auth identity and product repositories on the same approved TEST database.
- Provide the ordinary application configuration required by validateEnvironment. Set PUBLIC_APP_URL and CORS_ALLOWED_ORIGINS to https://congdongngonngu.vn. Disable unrelated integrations unless needed and already approved. Keep diagnostic/probe hooks absent. The launcher must enforce NODE_ENV=test, PORT=4321, exact artifact identity and format switches independently of inherited environment.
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

Before starting any TEST application/background work, reuse the existing SELECT-only migration checksum gate against the validated private TEST connection. The software bundle carries only reviewed forward SQL and that gate; it excludes migration runners, down scripts and seeds. A mismatch stops activation without schema changes. The CI synthetic configuration check does not connect to the database.

Stop must verify exact unit/stage ownership, bound graceful shutdown, kill only the owned control group if needed, and prove no residual owned processes/listener before deleting exact owned software. Never remove TEST env, DB/R2 cleanup ownership, fixture metadata, audit records or unrelated releases as software cleanup. Runtime timeout is not a fixture-cleanup proof. Keep artifacts on uncertain shutdown for recovery.
