#!/usr/bin/env python3
"""Bounded ordinary application archive; no credentials or diagnostic payload."""
import hashlib, pathlib, os, re, sys, tarfile

MAX_ARCHIVE_BYTES = 384 * 1024 * 1024
MAX_MEMBER_BYTES = 192 * 1024 * 1024
MAX_TOTAL_BYTES = 768 * 1024 * 1024
MAX_MEMBERS = 50000

def extract(archive, root, checksum):
    if sys.flags.optimize:
        raise ValueError('optimized validation is disabled')
    root=pathlib.Path(root); archive=pathlib.Path(archive)
    assert root.is_absolute() and root.resolve()==root and not root.is_symlink()
    assert archive==root/'bundle.tgz' and archive.is_file() and not archive.is_symlink()
    assert 0 < archive.stat().st_size <= MAX_ARCHIVE_BYTES
    assert len(checksum)==64 and all(c in '0123456789abcdef' for c in checksum)
    h=hashlib.sha256()
    with archive.open('rb') as stream:
        for b in iter(lambda:stream.read(1048576),b''):h.update(b)
    assert h.hexdigest()==checksum
    with tarfile.open(archive,'r:gz') as tar:
        seen=set();total=0;members=[]
        for m in tar:
            assert len(members) < MAX_MEMBERS
            members.append(m);p=pathlib.PurePosixPath(m.name)
            assert str(p)==m.name.rstrip('/') and not p.is_absolute() and '..' not in p.parts
            assert len(p.parts)<=40 and len(m.name)<=2048 and p.parts and str(p) not in seen
            seen.add(str(p))
            assert all(not x.lower().startswith('.env') and x not in ('.git','.ssh','.npmrc') for x in p.parts)
            assert p.parts[0] in ('dist','node_modules','scripts','runtime','database','package.json','.source-sha')
            assert p.parts[0] != 'runtime' or str(p) in ('runtime','runtime/node','runtime/LICENSE')
            assert p.parts[0] != 'database' or str(p) in ('database','database/migrations') or (re.fullmatch(r'database/migrations/[0-9]{4}_[a-z0-9_]+\.sql',str(p)) and not str(p).endswith('.down.sql'))
            assert p.parts[0] not in ('package.json','.source-sha') or len(p.parts)==1
            assert m.isfile() or m.isdir()
            assert 0 <= m.size <= MAX_MEMBER_BYTES
            total += m.size; assert total <= MAX_TOTAL_BYTES
        assert {'dist/main.js','package.json','.source-sha','runtime/node','runtime/LICENSE','scripts/deploy/phase30-test-unit.sh','scripts/deploy/phase30-test-config.cjs','scripts/phase30-sql-target.cjs'} <= seen
        assert {'scripts/deploy/check-migrations.cjs','scripts/deploy/release-checks.cjs','database/migrations/0042_phase30_message_attachment_fingerprints.sql'} <= seen
        assert not any(x.name not in ('bundle.tgz','.test-deploy-owner') for x in root.iterdir())
        owner = root / '.test-deploy-owner'
        if owner.exists() or owner.is_symlink():
            assert not owner.is_symlink() and owner.is_file() and owner.stat().st_nlink == 1
        for m in members:
            dest=root/m.name
            if m.isdir():dest.mkdir(parents=True,exist_ok=True);os.chmod(dest,0o700)
            else:
                dest.parent.mkdir(parents=True,exist_ok=True)
                with tar.extractfile(m) as source,dest.open('xb') as out:
                    while True:
                        b=source.read(1048576)
                        if not b:break
                        out.write(b)
                os.chmod(dest,0o700 if m.mode & 0o111 else 0o600)
    archive.unlink()

if __name__=='__main__':
    try:
        assert len(sys.argv)==4
        extract(*sys.argv[1:]);print('TEST_SOFTWARE_EXTRACT=PASS')
    except Exception:
        print('TEST_SOFTWARE_EXTRACT=REJECTED',file=sys.stderr);sys.exit(1)
