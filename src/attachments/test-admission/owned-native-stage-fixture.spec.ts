import {
  lstat,
  mkdir,
  rm,
  writeFile,
  readFile,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { withOwnedNativeStage } from "../../../test/phase30/owned-native-stage.fixture";
it.each(["NATIVE_SQL_MISSING_PIN", "GRAPH_READ_FAILED"])(
  "removes the exact pre-handoff stage after %s while preserving the original error",
  async (code) => {
    let original: unknown = Error(code);
    let root = "";
    try {
      const outcome = withOwnedNativeStage(async (owner) => {
        root = owner.root;
        await mkdir(path.join(root, "scratch"));
        await writeFile(path.join(root, "compiled-partial"), "partial");
        if (code === "GRAPH_READ_FAILED") {
          try {
            await readFile(path.join(root, "missing-compiled-graph"));
          } catch (error) {
            original = error;
            throw error;
          }
        }
        throw original;
      }).catch((error) => error);
      expect(await outcome).toBe(original);
      await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
  },
);

import { open, rename, symlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { inspectNativeStageCleanupDebt } from "../../../test/phase30/owned-native-stage.fixture";
it("waits for the exact original FileHandle close before setup cleanup", async () => {
  let release!: () => void,
    entered!: () => void,
    root = "",
    closed = false;
  const pending = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    original = Error("WRITE_FAILED");
  const task = withOwnedNativeStage(async (owner) => {
    root = owner.root;
    const handle = await open(path.join(root, "partial"), "wx");
    const actual = handle.close.bind(handle);
    handle.close = async () => {
      entered();
      await pending;
      await actual();
      closed = true;
    };
    owner.track(handle);
    await owner.use(handle, async () => {
      throw original;
    });
  });
  const outcome = task.catch((error) => error);
  try {
    await started;
    expect((await lstat(root)).isDirectory()).toBe(true);
    expect(closed).toBe(false);
    release();
    expect(await outcome).toBe(original);
    expect(closed).toBe(true);
    await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    release();
    await outcome;
    if (root) await rm(root, { recursive: true, force: true });
  }
});
it("retains failed original close custody and the original read failure separately", async () => {
  let root = "";
  const original = Error("READ_FAILED"),
    closeFailure = Error("CLOSE_FAILED");
  let handle: FileHandle | undefined,
    actualClose: (() => Promise<void>) | undefined;
  try {
    await expect(
      withOwnedNativeStage(async (owner) => {
        root = owner.root;
        handle = await open(path.join(root, "partial"), "wx");
        actualClose = handle.close.bind(handle);
        handle.close = async () => {
          throw closeFailure;
        };
        owner.track(handle);
        await owner.use(handle, async () => {
          throw original;
        });
      }),
    ).rejects.toBe(original);
    expect(inspectNativeStageCleanupDebt(original)).toEqual([
      { root, code: "NATIVE_SQL_STAGE_CLOSE_UNKNOWN" },
    ]);
    expect((await lstat(root)).isDirectory()).toBe(true);
  } finally {
    await actualClose?.();
    if (root) await rm(root, { recursive: true, force: true });
  }
});
it("refuses to remove a replacement root inode and preserves the original error", async () => {
  let root = "",
    backup = "";
  const original = Error("VERIFY_FAILED");
  try {
    await expect(
      withOwnedNativeStage(async (owner) => {
        root = owner.root;
        backup = root + "-original";
        await rename(root, backup);
        await mkdir(root);
        await writeFile(path.join(root, "replacement"), "keep");
        throw original;
      }),
    ).rejects.toBe(original);
    expect(inspectNativeStageCleanupDebt(original)).toEqual([
      { root, code: "NATIVE_SQL_STAGE_ROOT_CHANGED" },
    ]);
    expect((await lstat(path.join(root, "replacement"))).isFile()).toBe(true);
    expect((await lstat(backup)).isDirectory()).toBe(true);
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
    if (backup) await rm(backup, { recursive: true, force: true });
  }
});
it("hands off once and retains nonempty original scratch after handoff", async () => {
  let root = "";
  const owner = await withOwnedNativeStage(async (owner) => {
    root = owner.root;
    await mkdir(path.join(root, "scratch"));
    return owner;
  });
  try {
    expect((await lstat(root)).isDirectory()).toBe(true);
    await expect(owner.cleanupSetup()).rejects.toThrow(
      "NATIVE_SQL_STAGE_ALREADY_HANDED_OFF",
    );
    const retained = path.join(root, "scratch", "phase30-worker-original");
    await mkdir(retained);
    await expect(owner.closeRetired()).rejects.toThrow(
      "NATIVE_SQL_ORIGINAL_SCRATCH_RETAINED",
    );
    expect((await lstat(retained)).isDirectory()).toBe(true);
    await rm(retained, { recursive: true });
    await owner.closeRetired();
    await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
});
it("retains nonempty scratch even when construction itself fails", async () => {
  let root = "";
  const original = Error("CONSTRUCTOR_FAILED");
  try {
    await expect(
      withOwnedNativeStage(async (owner) => {
        root = owner.root;
        await mkdir(path.join(root, "scratch"));
        await writeFile(path.join(root, "scratch", "unknown"), "retained");
        throw original;
      }),
    ).rejects.toBe(original);
    expect(inspectNativeStageCleanupDebt(original)).toEqual([
      { root, code: "NATIVE_SQL_ORIGINAL_SCRATCH_RETAINED" },
    ]);
    expect((await lstat(root)).isDirectory()).toBe(true);
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
});

it("refuses a replacement root symlink without following it", async () => {
  let root = "",
    backup = "";
  const original = Error("GRAPH_CHANGED");
  let linked = false;
  try {
    await expect(
      withOwnedNativeStage(async (owner) => {
        root = owner.root;
        backup = root + "-original";
        await rename(root, backup);
        await symlink(
          backup,
          root,
          process.platform === "win32" ? "junction" : "dir",
        );
        linked = true;
        throw original;
      }),
    ).rejects.toBe(original);
    expect(inspectNativeStageCleanupDebt(original)).toEqual([
      { root, code: "NATIVE_SQL_STAGE_ROOT_CHANGED" },
    ]);
    expect((await lstat(root)).isSymbolicLink()).toBe(true);
    expect((await lstat(backup)).isDirectory()).toBe(true);
  } finally {
    if (linked) await unlink(root);
    else if (root) await rm(root, { recursive: true, force: true });
    if (backup) await rm(backup, { recursive: true, force: true });
  }
});
