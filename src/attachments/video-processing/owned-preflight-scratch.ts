/** Private serial read storage for one invocation's pinned program preflight.
 * Callers must consume bytes within the callback and never retain a view.
 * This is not storage for media snapshots or a cross-invocation pool.
 */
export function createOwnedPreflightScratch() {
  let storage: Buffer | undefined;
  let pending = false;
  let closed = false;
  return Object.freeze({
    async run(size: number, work: (bytes: Buffer) => Promise<void>): Promise<void> {
      if (closed || pending || !Number.isSafeInteger(size) || size < 1 || size > 1048576 || typeof work !== "function") {
        throw new Error("PREFLIGHT_SCRATCH_UNAVAILABLE");
      }
      pending = true;
      try {
        if (!storage || storage.length < size) storage = Buffer.alloc(size);
        await work(storage.subarray(0, size));
      } finally {
        pending = false;
      }
    },
    close(): boolean {
      if (pending) return false;
      closed = true;
      storage = undefined;
      return true;
    },
  });
}
