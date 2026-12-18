"""Conservative release retention for the existing real-directory deployment."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from functools import lru_cache

RUN = re.compile(r"[0-9a-f]{40}-[0-9]+-[0-9]+$")
TERMINAL = {"verified", "rolled_back", "failed_without_activation", "failed_before_intent"}


def inode(p):
    s = p.stat()
    return f"{s.st_dev}:{s.st_ino}"


@lru_cache(maxsize=1)
def mounted_paths():
    return {
        re.sub(r"\\([0-7]{3})", lambda match: chr(int(match[1], 8)), line.split()[4])
        for line in Path("/proc/self/mountinfo").read_text().splitlines()
    }


def directory(p, device, owner):
    s = p.lstat()
    if not stat.S_ISDIR(s.st_mode) or s.st_dev != device or (owner is not None and s.st_uid != owner):
        raise ValueError(f"Unsafe deployment directory: {p}")
    if p.is_mount() or str(p) in mounted_paths():
        raise ValueError(f"Mount in deployment directory: {p}")


def read_json(p):
    if p.is_symlink() or not p.is_file():
        raise ValueError(f"Unsafe metadata: {p}")
    return json.loads(p.read_text())


def walk(p, device, owner):
    """Walk physical directories only, checking filesystem boundaries."""
    directory(p, device, owner)
    for entry in p.iterdir():
        if entry.is_symlink():
            yield entry
        elif entry.is_dir():
            yield from walk(entry, device, owner)
        else:
            yield entry


def process_references(base, processes=None):
    refs = set()
    owner = base.stat().st_uid
    for proc in Path("/proc").iterdir() if processes is None else processes:
        if not proc.name.isdecimal():
            continue
        try:
            uid = proc.stat().st_uid
            args = (proc / "cmdline").read_bytes().split(b"\0")
            values = [os.fsdecode(arg) for arg in args]
            relevant = uid == owner or any(str(base) in value for value in values)
            if base.name == "frontend" and (proc / "comm").read_text().strip() == "nginx":
                relevant = True
            if int(proc.name) != os.getpid():
                for value in values:
                    direct = value.split("=", 1)[-1] if value.startswith("-") else value
                    if direct.startswith(str(base) + "/"):
                        refs.add(direct)
            entries = [proc / name for name in ("cwd", "root", "exe")]
            try:
                entries.extend((proc / "fd").iterdir())
            except PermissionError:
                if relevant:
                    raise ValueError(f"Cannot inspect application process {proc.name}")
            for entry in entries:
                try:
                    refs.add(os.readlink(entry))
                except FileNotFoundError:
                    pass
                except PermissionError:
                    if relevant:
                        raise ValueError(f"Cannot inspect application process {proc.name}")
            try:
                for line in (proc / "maps").read_text().splitlines():
                    fields = line.split(maxsplit=5)
                    if len(fields) == 6:
                        refs.add(fields[5])
            except PermissionError:
                if relevant:
                    raise ValueError(f"Cannot inspect application process {proc.name}")
        except (FileNotFoundError, ProcessLookupError):
            continue
    return refs


def within(value, root):
    value = str(value).removesuffix(" (deleted)")
    return value == str(root) or value.startswith(str(root) + "/")


def archive(base, run, release):
    owner = base.stat().st_uid
    group = base.stat().st_gid
    history = base / ".deployment-history"
    if not history.exists():
        history.mkdir(mode=0o700)
        if os.geteuid() == 0:
            os.chown(history, owner, group)
    directory(history, base.stat().st_dev, owner)
    dest = history / run
    if not dest.exists():
        dest.mkdir(mode=0o700)
        if os.geteuid() == 0:
            os.chown(dest, owner, group)
    directory(dest, base.stat().st_dev, owner)
    for name in ("activation-intent.json", "runtime.before.json", ".source-sha"):
        source = release / name
        if not source.exists():
            continue
        if source.is_symlink() or not source.is_file() or source.stat().st_nlink != 1 or source.stat().st_uid != owner:
            raise ValueError(f"Unsafe release metadata: {source}")
        target = dest / name
        if target.exists():
            if target.is_symlink() or target.read_bytes() != source.read_bytes():
                raise ValueError(f"Conflicting history: {target}")
        else:
            with target.open("xb") as out:
                out.write(source.read_bytes())
                out.flush()
                if os.geteuid() == 0:
                    os.fchown(out.fileno(), owner, group)
                os.fchmod(out.fileno(), 0o600)
                os.fsync(out.fileno())
    for p in (dest, history, base):
        fd = os.open(p, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def inventory(base, app):
    device = base.stat().st_dev
    owner = base.stat().st_uid
    mounted_paths.cache_clear()
    directory(base, device, owner)
    live = base / "dist"
    if not live.is_dir():
        raise ValueError("Live dist is missing or dangling")
    if live.is_symlink() and not within(live.resolve(strict=True), base / ".releases"):
        raise ValueError("Live dist target escapes release root")
    if app == "backend" and (live / "node_modules").is_symlink() and not (live / "node_modules").is_dir():
        raise ValueError("Live dependency target is missing")
    root = base / ".releases"
    if root.exists() or root.is_symlink():
        directory(root, device, owner)
    if (base / ".bootstrap-state.json").exists() or (base / ".bootstrap-state.json").is_symlink():
        raise ValueError("Bootstrap recovery journal exists; retain all artifacts")
    ledger = base / ".deployment-ledger.jsonl"
    rows = []
    if ledger.exists() or ledger.is_symlink():
        if ledger.is_symlink() or not ledger.is_file():
            raise ValueError("Unsafe deployment ledger")
        rows = [json.loads(line) for line in ledger.read_text().splitlines()]
    groups = {}
    for p in root.iterdir() if root.exists() else ():
        if RUN.fullmatch(p.name):
            groups.setdefault(p.name, {})["release"] = p
    for p in base.iterdir():
        for prefix, key in ((".cdnn-next-", "next"), (".cdnn-rollback-", "rollback")):
            if p.name.startswith(prefix) and RUN.fullmatch(p.name[len(prefix):]):
                groups.setdefault(p.name[len(prefix):], {})[key] = p
    if rows and rows[-1].get("result") == "rollback_failed":
        raise ValueError("Most recent deployment rollback failed")
    results = {}
    for index, row in enumerate(rows):
        candidate = row.get("retained_original", "")
        for run in groups:
            if candidate == str(base / (".cdnn-next-" + run)):
                if row.get("attempted_sha") != run[:40]:
                    raise ValueError("Ledger SHA does not match deployment path")
                results[run] = {**row, "order": index}
    # An unresolved activation anywhere in this app prevents all pruning.
    for run, paths in groups.items():
        release = paths.get("release")
        intent = release / "activation-intent.json" if release else None
        if intent and (intent.exists() or intent.is_symlink()):
            data = read_json(intent)
            if data.get("sha") != run[:40] or data.get("candidate") != str(base / (".cdnn-next-" + run)):
                raise ValueError("Unexpected activation intent")
            if results.get(run, {}).get("result") not in TERMINAL:
                raise ValueError(f"Unresolved deployment: {run}")
        if results.get(run, {}).get("result") == "rollback_failed":
            raise ValueError(f"Failed rollback: {run}")
    return root, groups, results


def plan(base, app, refs):
    root, groups, results = inventory(base, app)
    device = base.stat().st_dev
    owner = base.stat().st_uid
    live = base / "dist"
    candidates = []
    for run, paths in groups.items():
        row = results.get(run, {})
        p = paths.get("next")
        if row.get("result") == "verified" and row.get("backup_inode") and p:
            directory(p, device, owner)
            if inode(p) != row["backup_inode"]:
                raise ValueError(f"Backup inode changed: {p}")
            candidates.append((row["order"], p))
    candidates.sort(reverse=True)
    protected = {p for _, p in candidates[:2]}
    # Older deployments without explicit backup verification need operator review.
    for run, paths in groups.items():
        row = results.get(run, {})
        release = paths.get("release")
        staged = release and (release / ".retention-staging").is_file() and not (release / ".retention-staging").is_symlink()
        staging_only = (
            staged and set(paths) == {"release"}
            and not (release / "activation-intent.json").exists() and not row
        )
        if not staging_only and (row.get("result") not in TERMINAL or "backup_inode" not in row):
            protected.update(paths.values())
    all_paths = {p for paths in groups.values() for p in paths.values()}
    links = {}
    for p in all_paths:
        directory(p, device, owner)
        links[p] = list(walk(p, device, owner))
        if any(within(ref, p) for ref in refs) or any(entry.name == ".env" for entry in links[p]):
            protected.add(p)
    # Inspect references in the live tree and other app-local paths, including
    # baseline links. These trees are never deleted and can have mixed owners.
    outside_links = []
    for p in base.iterdir():
        if p in all_paths:
            continue
        if p.is_symlink():
            outside_links.append(p)
        elif p == root:
            for child in root.iterdir():
                if child not in all_paths:
                    if child.is_symlink():
                        outside_links.append(child)
                    elif child.is_dir():
                        outside_links.extend(walk(child, device, owner=None))
        elif p.is_dir() and p.name not in (".git", ".deployment-history"):
            outside_links.extend(walk(p, device, owner=None))
    def protect_targets(entries):
        for entry in entries:
            if entry.is_symlink():
                direct = Path(os.path.abspath(entry.parent / os.readlink(entry)))
                target = entry.resolve(strict=False)
                protected.update(p for p in all_paths if within(direct, p) or within(target, p))
    protect_targets(outside_links)
    if app == "frontend":
        for run, paths in groups.items():
            row = results.get(run, {})
            if row.get("result") in ("failed_before_intent", "failed_without_activation"):
                continue
            for p in paths.values():
                assets = p / "assets"
                if assets.is_dir():
                    for file in walk(assets, device, owner):
                        target = live / "assets" / file.relative_to(assets)
                        if file.is_symlink() or not target.is_file() or target.is_symlink() or file.read_bytes() != target.read_bytes():
                            protected.add(p)
                            break
    previous = None
    while previous != protected:
        previous = protected.copy()
        for p in previous:
            protect_targets(links[p])
    return sorted(((run, p) for run, paths in groups.items() for p in paths.values() if p not in protected), key=lambda item: item[1].parent == root)


def cleanup(base, app, apply, lock_fd=None, check_only=False):
    if base.resolve(strict=True) != base or not base.is_dir():
        raise ValueError("Unexpected deployment root")
    if os.geteuid() not in (0, base.stat().st_uid):
        raise ValueError("Run as the deployment owner or a privileged operator")
    lock = base / ".deploy.lock"
    if lock_fd is None:
        try:
            fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            if os.geteuid() == 0:
                os.fchown(fd, base.stat().st_uid, base.stat().st_gid)
        except FileExistsError:
            fd = os.open(lock, os.O_RDWR | os.O_NOFOLLOW)
    else:
        fd = lock_fd
    try:
        lock_stat = os.fstat(fd)
        if (
            not stat.S_ISREG(lock_stat.st_mode)
            or lock_stat.st_uid != base.stat().st_uid
            or (lock_stat.st_dev, lock_stat.st_ino) != (lock.stat().st_dev, lock.stat().st_ino)
            or lock.is_symlink()
        ):
            raise ValueError("Deployment lock identity changed")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if check_only:
            inventory(base, app)
            return
        actions = plan(base, app, process_references(base))
        for run, p in actions:
            print(f"{'DELETE' if apply else 'WOULD DELETE'} {p}", flush=True)
            if apply:
                release = base / ".releases" / run
                if p == release:
                    archive(base, run, release)
                # Re-evaluate references immediately before deletion under the lock.
                if not any(within(ref, p) for ref in process_references(base)):
                    shutil.rmtree(p)
                else:
                    # A newly referenced artifact may itself point at another release.
                    raise ValueError(f"Process reference appeared: {p}")
    finally:
        if lock_fd is None:
            os.close(fd)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--check", action="store_true")
    parser.add_argument("--lock-fd", type=int)
    parser.add_argument("--post-deploy-status", type=int)
    args = parser.parse_args()
    try:
        config = read_json(Path(__file__).with_name("bootstrap-config.json"))
        if config["app"] not in ("backend", "frontend") or config["base"] != "/var/www/congdongngonngu/" + config["app"]:
            raise ValueError("Invalid deployment configuration")
        cleanup(Path(config["base"]), config["app"], args.apply, args.lock_fd, args.check)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as exc:
        print(f"Retention deferred: {exc}", file=sys.stderr)
        sys.exit(args.post_deploy_status if args.post_deploy_status is not None else 1)
    sys.exit(args.post_deploy_status or 0)
