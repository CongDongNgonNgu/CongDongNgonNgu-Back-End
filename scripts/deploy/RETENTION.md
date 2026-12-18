# Deployment retention

The real-directory release path uses the same app-local `.deploy.lock` for archive upload,
build, atomic exchange, runtime verification, rollback and retention. A deployment is
identified by SHA, GitHub run and attempt. `.cdnn-next-*` holds the exact prior dist on
success. Frontend also creates a rollback copy containing the union of old and new
hashed assets. Backend dist/node_modules points into the corresponding source release.

After verifying the previous and new runtime, retain the two newest verified exact
originals (inode matched against the durable ledger). Required dependency releases,
symlink targets, process references and unresolved activation transactions take priority
over the limit. Never remove live dist or its assets. Frontend retention checks that
old asset bytes are still available in live dist before removing an artifact. Bootstrap
journals and baseline artifacts remain under the existing separate recovery procedure.
Legacy artifacts without explicit verified backup evidence are retained for operator review.

From a reviewed copy of this repository's deployment scripts, run as the deployment
account on the VPS:

```bash
python3 scripts/deploy/retention.py --dry-run
# Only after reviewing the paths, runtime and recovery state:
python3 scripts/deploy/retention.py --apply
```

The dry-run acquires the app lock and lists prospective deletions. The reference scan can inspect readable app-local directories with mixed ownership and still protects their symlink targets. Deletion candidates must match the app owner and filesystem. Apply uses the same
lock and rechecks process references. Neither command restarts services, reads .env
contents, accesses a database, or removes assets from live dist. Deployment metadata
is retained in .deployment-ledger.jsonl and .deployment-history/<run>/ before source
removal. Cleanup deferrals are reported on stderr without invalidating a healthy
deployment. Incomplete intent or rollback failure blocks pruning and the next activation pending recovery.

After manual deletion of old directories, inspect `stat dist`, `readlink dist`,
`readlink dist/node_modules` (Backend), and check both resolved targets exist. A running
process can retain already loaded code while its on-disk dependency target is gone.
Do not restart until the active artifact and dependency resolution are verified; missing
rollback artifacts limit recovery to a separately verified redeploy. Frontend old browser
assets are preserved inside live dist by the existing asset union; do not prune that union.

If inspection of relevant processes (including Nginx workers) is denied, retention defers. A privileged operator can use an independently reviewed, root-owned copy of the scripts to perform the same dry-run and apply with full process visibility. Do not run deploy-user-writable code as root. No sudo rule or scheduled privileged execution is installed by this change.
