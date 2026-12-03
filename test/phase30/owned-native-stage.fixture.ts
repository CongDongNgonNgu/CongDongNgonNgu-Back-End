import type { FileHandle } from "node:fs/promises";
import { chmod, lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
type CloseState = {
  state: "OPEN" | "PENDING" | "CLOSED" | "FAILED";
  task?: Promise<void>;
};
export interface OwnedNativeStage {
  readonly root: string;
  track<T extends FileHandle>(handle: T): T;
  close(handle: FileHandle): Promise<void>;
  use<T>(handle: FileHandle, work: () => Promise<T>): Promise<T>;
  cleanupSetup(): Promise<void>;
  closeRetired(): Promise<void>;
}
const debt = new Set<{
  original: unknown;
  owner: OwnedNativeStage;
  code: string;
}>();
/** Diagnostic only: retains original staging observers, never a process/cleanup grant. */
export function inspectNativeStageCleanupDebt(original: unknown) {
  return [...debt]
    .filter((entry) => Object.is(entry.original, original))
    .map((entry) =>
      Object.freeze({ root: entry.owner.root, code: entry.code }),
    );
}
/** Test-only stage lifecycle. Successful construction hands ownership to the caller exactly once. */
export async function withOwnedNativeStage<T>(
  build: (owner: OwnedNativeStage) => Promise<T>,
): Promise<T> {
  const parent = await realpath(tmpdir()),
    root = await mkdtemp(path.join(parent, "phase30-native-sql-"));
  let identity: { dev: bigint; ino: bigint } | undefined,
    handedOff = false,
    removed = false;
  const handles = new Map<FileHandle, CloseState>();
  const fail = (code: string): never => {
    throw Error(code);
  };
  async function remove() {
    if (removed) return;
    if ([...handles.values()].some((entry) => entry.state !== "CLOSED"))
      fail("NATIVE_SQL_STAGE_CLOSE_UNKNOWN");
    const actual = await lstat(root, { bigint: true });
    if (
      !identity ||
      !actual.isDirectory() ||
      actual.isSymbolicLink() ||
      actual.dev !== identity.dev ||
      actual.ino !== identity.ino ||
      (await realpath(root)) !== root ||
      path.dirname(root) !== parent ||
      (await realpath(tmpdir())) !== parent ||
      !path.basename(root).startsWith("phase30-native-sql-")
    )
      fail("NATIVE_SQL_STAGE_ROOT_CHANGED");
    const scratch = path.join(root, "scratch");
    let exists = true;
    try {
      const st = await lstat(scratch);
      if (!st.isDirectory() || st.isSymbolicLink())
        fail("NATIVE_SQL_STAGE_SCRATCH_CHANGED");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false;
      else throw error;
    }
    if (exists && (await readdir(scratch)).length)
      fail("NATIVE_SQL_ORIGINAL_SCRATCH_RETAINED");
    // Repeat root identity immediately before recursive removal; never follow a replacement root.
    const captured = identity;
    if (!captured) return fail("NATIVE_SQL_STAGE_ROOT_CHANGED");
    const final = await lstat(root, { bigint: true });
    if (
      final.dev !== captured.dev ||
      final.ino !== captured.ino ||
      !final.isDirectory() ||
      final.isSymbolicLink()
    )
      fail("NATIVE_SQL_STAGE_ROOT_CHANGED");
    await rm(root, { recursive: true });
    removed = true;
  }
  const owner: OwnedNativeStage = {
    root,
    track(handle) {
      if (handedOff || handles.has(handle))
        return fail("NATIVE_SQL_STAGE_HANDLE");
      handles.set(handle, { state: "OPEN" });
      return handle;
    },
    close(handle) {
      const entry = handles.get(handle);
      if (!entry) return Promise.reject(Error("NATIVE_SQL_STAGE_HANDLE"));
      if (entry.task) return entry.task;
      entry.state = "PENDING";
      entry.task = Promise.resolve()
        .then(() => handle.close())
        .then(
          () => {
            entry.state = "CLOSED";
          },
          (error) => {
            entry.state = "FAILED";
            throw error;
          },
        );
      return entry.task;
    },
    async use(handle, work) {
      let failed = false;
      try {
        return await work();
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        try {
          await owner.close(handle);
        } catch (error) {
          if (!failed) throw error;
        }
      }
    },
    async cleanupSetup() {
      if (handedOff) fail("NATIVE_SQL_STAGE_ALREADY_HANDED_OFF");
      await remove();
    },
    async closeRetired() {
      if (!handedOff) fail("NATIVE_SQL_STAGE_NOT_HANDED_OFF");
      await remove();
    },
  };
  try {
    const created = await lstat(root, { bigint: true });
    if (!created.isDirectory() || created.isSymbolicLink())
      fail("NATIVE_SQL_STAGE_ROOT_CHANGED");
    identity = { dev: created.dev, ino: created.ino };
    await chmod(root, 0o700);
    const result = await build(owner);
    handedOff = true;
    return result;
  } catch (original) {
    try {
      await owner.cleanupSetup();
    } catch (error) {
      debt.add({
        original,
        owner,
        code:
          error instanceof Error && /^NATIVE_SQL_[A-Z_]+$/.test(error.message)
            ? error.message
            : "NATIVE_SQL_STAGE_CLEANUP_FAILED",
      });
    }
    throw original;
  }
}
