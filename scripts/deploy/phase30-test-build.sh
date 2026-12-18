#!/usr/bin/env bash
# Same secret-free software build and full extraction check for PRs and dispatch.
set -euo pipefail
umask 077
[[ "$(uname -s):$(uname -m)" == Linux:x86_64 ]]
[[ "$TEST_SOURCE_SHA" =~ ^[a-f0-9]{40}$ && "$(git rev-parse HEAD)" == "$TEST_SOURCE_SHA" ]]
[[ "$(node -p process.versions.node)" == 24.18.1 ]]
[[ -d "$RUNNER_TEMP" && -n "$GITHUB_ENV" ]]
npm ci
npm run build:attachments -- --download
npm prune --omit=dev
npm audit --omit=dev --audit-level=moderate
build=$(mktemp -d "$RUNNER_TEMP/phase30-build.XXXXXXXX")
mkdir -m 700 "$build/app" "$build/roundtrip"
mkdir -p "$build/app/scripts/deploy" "$build/app/runtime" "$build/app/database/migrations"
cp -a dist node_modules package.json "$build/app/"
cp scripts/phase30-sql-target.cjs "$build/app/scripts/"
cp scripts/deploy/phase30-test-unit.sh scripts/deploy/phase30-test-config.cjs "$build/app/scripts/deploy/"
cp scripts/deploy/check-migrations.cjs scripts/deploy/release-checks.cjs "$build/app/scripts/deploy/"
find database/migrations -maxdepth 1 -type f -name '*.sql' ! -name '*.down.sql' -exec cp -- {} "$build/app/database/migrations/" \;
node_path=$(node -p 'process.execPath')
cp "$node_path" "$build/app/runtime/node"
cp "$(dirname "$(dirname "$node_path")")/LICENSE" "$build/app/runtime/LICENSE"
printf '%s\n' "$TEST_SOURCE_SHA" > "$build/app/.source-sha"
tar --dereference --hard-dereference -C "$build/app" -czf "$build/roundtrip/bundle.tgz" dist node_modules scripts runtime database package.json .source-sha
digest=$(sha256sum "$build/roundtrip/bundle.tgz" | cut -d' ' -f1)
cp "$build/roundtrip/bundle.tgz" "$build/bundle.tgz"
python3 -I scripts/deploy/phase30-test-bundle.py "$build/roundtrip/bundle.tgz" "$build/roundtrip" "$digest"
[[ "$("$build/roundtrip/runtime/node" -p process.versions.node)" == 24.18.1 ]]
# Compile-time/configuration proof only: synthetic credentials, no application/network.
node - "$build" <<'NODE'
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const base=process.argv[2],stage=path.join(base,'roundtrip');
const values={NODE_ENV:'test',PORT:'4321',PUBLIC_APP_URL:'https://congdongngonngu.vn',CORS_ALLOWED_ORIGINS:'https://congdongngonngu.vn',
 DATABASE_URL:'postgresql://synthetic:synthetic@ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
 JWT_ACCESS_SECRET:'synthetic-access-secret-01234567890123456789',JWT_REFRESH_SECRET:'synthetic-refresh-secret-01234567890123456789',
 STORAGE_PROVIDER:'r2',STORAGE_API_URL:'https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com',STORAGE_BUCKET:'congdongngonngu',
 STORAGE_ACCESS_KEY_ID:'synthetic-key',STORAGE_SECRET_ACCESS_KEY:'synthetic-secret',
 ATTACHMENTS_ENABLED:'true',ATTACHMENTS_IMAGE_ENABLED:'true',ATTACHMENTS_VIDEO_ENABLED:'true',ATTACHMENTS_TEXT_ENABLED:'true'};
const file=path.join(base,'synthetic.env');fs.writeFileSync(file,Object.entries(values).map(([k,v])=>k+'='+v).join('\n'),{mode:0o600,flag:'wx'});
try{
 const r=spawnSync(path.join(stage,'runtime/node'),[path.join(stage,'scripts/deploy/phase30-test-config.cjs'),'check',file,stage,process.env.TEST_SOURCE_SHA],{env:{PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:10000});
 if(r.error||r.status!==0)throw Error('FULL_BUNDLE_CONFIG_CHECK_FAILED');
 const result=JSON.parse(r.stdout);if(result.privateTestConfig!=='VALID'||!result.formats.video||result.identityStore!=='postgres')throw Error('FULL_BUNDLE_CONFIG_MISMATCH');
 console.log('FULL_APPLICATION_BUNDLE_ROUNDTRIP=PASS; applicationStarted=false; networkCalls=false');
}finally{fs.unlinkSync(file);}
NODE
printf 'TEST_BUNDLE=%s/bundle.tgz\nTEST_BUNDLE_SHA256=%s\n' "$build" "$digest" >> "$GITHUB_ENV"
printf 'TEST_SOFTWARE_SHA256=%s\n' "$digest"
