#!/usr/bin/env python3
"""Fixed offline software bundle transport, never an application upload limit."""
import hashlib
import os
from pathlib import Path, PurePosixPath
import stat
import sys
import tarfile

MAX_ARCHIVE = 192 * 1048576
MAX_TOTAL = 512 * 1048576
MAX_FILE = 256 * 1048576
MAX_ENTRIES = 8192
ROOT_FILES = {"harness.cjs", "unit-boundary.cjs", "fixture.json", "boundary.mp4", "SHA256SUMS"}
ROOT_DIRS = {"compiled", "brokers", "processors", "runtime"}


def require(value):
    if not value:
        raise ValueError("OFFLINE_BUNDLE_REJECTED")


def safe_name(name):
    require(isinstance(name, str) and 0 < len(name) <= 1024)
    require(all(c in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/._+-" for c in name))
    parts = PurePosixPath(name).parts
    require(parts and not name.startswith("/") and all(p not in (".", "..") for p in parts))
    require(str(PurePosixPath(name)) == name and len(parts) <= 32)
    require(all(not p.lower().startswith(".env") and p.lower() not in {"node_modules", ".git", ".ssh", ".npmrc", "credentials", "id_rsa", "id_ed25519", "known_hosts"} for p in parts))
    require(parts[0] in ROOT_DIRS or len(parts) == 1 and name in ROOT_FILES)
    return name


def digest(file):
    value = hashlib.sha256()
    with open(file, "rb") as stream:
        for chunk in iter(lambda: stream.read(1048576), b""):
            value.update(chunk)
    return value.hexdigest()


def inventory(root):
    require(root.is_dir() and not root.is_symlink())
    result = {}
    total = 0
    entries = 0
    for base, dirs, files in os.walk(root, followlinks=False):
        for name in sorted(dirs + files):
            file = Path(base) / name
            relative = safe_name(file.relative_to(root).as_posix())
            info = file.lstat()
            entries += 1
            require(entries <= MAX_ENTRIES and (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)))
            if stat.S_ISREG(info.st_mode):
                require(info.st_nlink == 1 and info.st_size <= MAX_FILE)
                total += info.st_size
                require(total <= MAX_TOTAL)
                result[relative] = digest(file)
    require(ROOT_FILES - {"SHA256SUMS"} <= result.keys())
    require({"runtime/node", "runtime/LICENSE"} <= result.keys())
    return result


def pack(root, archive):
    require(root.is_absolute() and root.resolve() == root and archive.is_absolute())
    require(not archive.exists() and not (root / "SHA256SUMS").exists())
    files = inventory(root)
    with open(root / "SHA256SUMS", "x", encoding="ascii", newline="\n") as stream:
        for name, checksum in sorted(files.items()):
            stream.write(checksum + "  " + name + "\n")
    os.chmod(root / "SHA256SUMS", 0o400)
    inventory(root)
    try:
        with tarfile.open(archive, "x:gz", format=tarfile.USTAR_FORMAT) as tar:
            for base, dirs, names in os.walk(root, followlinks=False):
                for name in sorted(dirs + names):
                    file = Path(base) / name
                    tar.add(file, arcname=safe_name(file.relative_to(root).as_posix()), recursive=False)
        require(archive.stat().st_size <= MAX_ARCHIVE)
    except BaseException:
        if archive.exists():
            archive.unlink()
        raise
    print("OFFLINE_BUNDLE_TAR_SHA256=" + digest(archive))


def extract(archive, root, checksum):
    require(root.is_absolute() and root.resolve() == root and not root.is_symlink())
    require(archive == root / "bundle.tgz" and archive.is_file() and not archive.is_symlink())
    require(archive.stat().st_size <= MAX_ARCHIVE and len(checksum) == 64 and all(c in "0123456789abcdef" for c in checksum))
    require(digest(archive) == checksum and set(os.listdir(root)) == {"bundle.tgz"})
    total = 0
    seen = set()
    with tarfile.open(archive, "r|gz") as tar:
        for member in tar:
            name = safe_name(member.name)
            require(name not in seen and len(seen) < MAX_ENTRIES and (member.isfile() or member.isdir()))
            seen.add(name)
            require(0 <= member.size <= MAX_FILE and (member.isfile() or member.size == 0))
            total += member.size
            require(total <= MAX_TOTAL)
            target = root / name
            # Never follow a pre-existing link, including parent components.
            parent = root
            for part in PurePosixPath(name).parts[:-1]:
                parent /= part
                if not parent.exists():
                    parent.mkdir(mode=0o700)
                require(parent.is_dir() and not parent.is_symlink())
            if member.isdir():
                if not target.exists():
                    target.mkdir(mode=0o700)
                require(target.is_dir() and not target.is_symlink())
                continue
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
            fd = os.open(target, flags, 0o700 if member.mode & 0o111 else 0o600)
            with os.fdopen(fd, "wb") as out:
                source = tar.extractfile(member)
                remaining = member.size
                while remaining:
                    chunk = source.read(min(1048576, remaining))
                    require(chunk)
                    out.write(chunk)
                    remaining -= len(chunk)
            # Seal after the complete stream closes, before any bundled execution.
            os.chmod(target, 0o555 if member.mode & 0o111 else 0o444)
    manifest = root / "SHA256SUMS"
    require(manifest.is_file() and manifest.stat().st_size <= 1048576)
    expected = {}
    for line in manifest.read_text(encoding="ascii").splitlines():
        require(len(line) > 66 and line[64:66] == "  ")
        value, name = line[:64], safe_name(line[66:])
        require(name != "SHA256SUMS" and name not in expected and all(c in "0123456789abcdef" for c in value))
        expected[name] = value
    archive.unlink()
    actual = inventory(root)
    actual.pop("SHA256SUMS")
    require(actual == expected)
    print("OFFLINE_BUNDLE_INVENTORY=PASS; files=" + str(len(actual)))


if __name__ == "__main__":
    try:
        if len(sys.argv) == 4 and sys.argv[1] == "pack":
            pack(Path(sys.argv[2]), Path(sys.argv[3]))
        elif len(sys.argv) == 5 and sys.argv[1] == "extract":
            extract(Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4])
        else:
            raise ValueError("OFFLINE_BUNDLE_ARGUMENTS")
    except Exception:
        print("OFFLINE_BUNDLE_REJECTED", file=sys.stderr)
        sys.exit(1)
