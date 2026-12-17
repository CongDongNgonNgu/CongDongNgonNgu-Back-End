import { createHash } from "node:crypto";
import { appendFile, open, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { withOwnedNativeStage, type OwnedNativeStage } from "../../../test/phase30/owned-native-stage.fixture";
import { hashOriginalNativeSqlFile } from "../../../test/phase30/native-video-sql-startup.fixture";

async function fixture(setup: (file: string, owner: OwnedNativeStage) => Promise<string>) {
  const { owner, value } = await withOwnedNativeStage(async (owner) => ({
    owner,
    value: await setup(path.join(owner.root, "original"), owner),
  }));
  await owner.closeRetired();
  return value;
}
function observe(owner: OwnedNativeStage, inspect: (handle: FileHandle) => void) {
  const track = owner.track.bind(owner);
  owner.track = (handle) => { inspect(handle); return track(handle); };
}
it("hashes exact original bytes through bounded reads and closes the original FD", async () => {
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 13, 0xa5);
  let total = 0, calls = 0, closed = false;
  const value = await fixture(async (file, owner) => {
    await writeFile(file, bytes);
    observe(owner, (handle) => {
      const read = handle.read.bind(handle), close = handle.close.bind(handle);
      handle.readFile = async () => { throw Error("WHOLE_FILE_ALLOCATION"); };
      handle.read = (async (buffer: Buffer, offset: number, length: number, position: number) => {
        expect(buffer.length).toBeLessThanOrEqual(65536);
        expect(length).toBeLessThanOrEqual(65536);
        calls++;
        const result = await read(buffer, offset, length, position);
        total += result.bytesRead;
        return result;
      }) as typeof handle.read;
      handle.close = async () => { await close(); closed = true; };
    });
    const result = await hashOriginalNativeSqlFile(owner, file);
    expect(closed).toBe(true);
    return result;
  });
  expect(value).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(total).toBe(bytes.length);
  expect(calls).toBeGreaterThan(32);
});
it("rejects growth of the original file while reading instead of publishing a partial pin", async () => {
  await expect(fixture(async (file, owner) => {
    await writeFile(file, Buffer.alloc(131072, 7));
    observe(owner, (handle) => {
      const read = handle.read.bind(handle);
      let changed = false;
      handle.read = (async (buffer: Buffer, offset: number, length: number, position: number) => {
        const result = await read(buffer, offset, length, position);
        if (!changed) { changed = true; await appendFile(file, Buffer.from([8])); }
        return result;
      }) as typeof handle.read;
    });
    return hashOriginalNativeSqlFile(owner, file);
  })).rejects.toThrow("NATIVE_SQL_NODE_IDENTITY");
});
it.each([0, 128 * 1024 * 1024 + 1])("rejects original size %s before any byte read", async (size) => {
  let reads = 0;
  await expect(fixture(async (file, owner) => {
    const handle = await open(file, "wx");
    try { await handle.truncate(size); } finally { await handle.close(); }
    observe(owner, (handle) => {
      const read = handle.read.bind(handle);
      handle.read = (async (...args: any[]) => { reads++; return (read as any)(...args); }) as typeof handle.read;
    });
    return hashOriginalNativeSqlFile(owner, file);
  })).rejects.toThrow("NATIVE_SQL_NODE_IDENTITY");
  expect(reads).toBe(0);
});

it("keeps the hash pending until the actual original close acknowledges", async () => {
  let release!: () => void, entered!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; }),
    closing = new Promise<void>((resolve) => { entered = resolve; });
  let returned = false;
  const task = fixture(async (file, owner) => {
    await writeFile(file, Buffer.from("exact original"));
    observe(owner, (handle) => {
      const close = handle.close.bind(handle);
      handle.close = async () => { entered(); await pending; await close(); };
    });
    return hashOriginalNativeSqlFile(owner, file);
  }).then((value) => { returned = true; return value; });
  try {
    await closing;
    expect(returned).toBe(false);
    release();
    expect(await task).toBe(createHash("sha256").update("exact original").digest("hex"));
    expect(returned).toBe(true);
  } finally { release(); await task; }
});
