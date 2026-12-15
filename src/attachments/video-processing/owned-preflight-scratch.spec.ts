import { createOwnedPreflightScratch } from './owned-preflight-scratch';

describe('private preflight read scratch', () => {
  it('keeps bounded serial storage within one owner and grows only when needed', async () => {
    const scratch = createOwnedPreflightScratch();
    let first: ArrayBufferLike | undefined;
    await scratch.run(32, async bytes => { expect(bytes.length).toBe(32); first = bytes.buffer; });
    await scratch.run(16, async bytes => { expect(bytes.length).toBe(16); expect(bytes.buffer).toBe(first); });
    let large: ArrayBufferLike | undefined;
    await scratch.run(1048576, async bytes => { expect(bytes.length).toBe(1048576); large = bytes.buffer; });
    await scratch.run(4096, async bytes => { expect(bytes.buffer).toBe(large); expect(bytes.length).toBe(4096); });
    expect(scratch.close()).toBe(true);
  });

  it('never shares mutable storage across independent owners', async () => {
    const left = createOwnedPreflightScratch(), right = createOwnedPreflightScratch();
    let first: ArrayBufferLike | undefined;
    await left.run(64, async bytes => { bytes.fill(17); first = bytes.buffer; });
    await right.run(64, async bytes => { expect(bytes.buffer).not.toBe(first); bytes.fill(29); });
    await left.run(64, async bytes => { expect([...bytes]).toEqual(Array(64).fill(17)); });
    expect(left.close()).toBe(true); expect(right.close()).toBe(true);
  });

  it('rejects overlapping reads and refuses disposal while the original callback is pending', async () => {
    const scratch = createOwnedPreflightScratch();
    let finish!: () => void;
    const original = scratch.run(64, async bytes => {
      bytes.fill(23);
      await new Promise<void>(resolve => { finish = resolve; });
      expect([...bytes]).toEqual(Array(64).fill(23));
    });
    const later = jest.fn(async () => {});
    await expect(scratch.run(64, later)).rejects.toThrow();
    expect(later).not.toHaveBeenCalled(); expect(scratch.close()).toBe(false);
    finish(); await original;
    expect(scratch.close()).toBe(true); expect(scratch.close()).toBe(true);
    await expect(scratch.run(1, later)).rejects.toThrow();
    expect(later).not.toHaveBeenCalled();
  });

  it('retains the exact callback failure and releases its exclusive lease after settlement', async () => {
    const scratch = createOwnedPreflightScratch(), original = new Error('original read failure');
    await expect(scratch.run(32, async () => { throw original; })).rejects.toBe(original);
    await expect(scratch.run(32, async bytes => { expect(bytes.length).toBe(32); })).resolves.toBeUndefined();
    expect(scratch.close()).toBe(true);
  });

  it('rejects invalid bounds and callbacks before invoking work', async () => {
    const scratch = createOwnedPreflightScratch(), work = jest.fn(async () => {});
    for (const size of [0, -1, 1.5, NaN, Infinity, 1048577]) await expect(scratch.run(size, work)).rejects.toThrow();
    await expect(scratch.run(32, undefined as never)).rejects.toThrow();
    expect(work).not.toHaveBeenCalled(); expect(scratch.close()).toBe(true);
  });
});
