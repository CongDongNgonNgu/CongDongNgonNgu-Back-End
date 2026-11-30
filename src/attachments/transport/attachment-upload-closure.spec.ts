import { Readable } from "node:stream";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withAttachmentUpload } from "./attachment-upload";
jest.mock("node:fs/promises", () => {
  const actual = jest.requireActual("node:fs/promises");
  return { ...actual, rm: jest.fn(actual.rm) };
});
const actual =
  jest.requireActual<typeof import("node:fs/promises")>("node:fs/promises");
describe("actual original upload local closure notification", () => {
  let root: string;
  beforeEach(async () => {
    (rm as jest.Mock).mockReset().mockImplementation(actual.rm);
    root = await mkdtemp(join(tmpdir(), "phase30-spool-closure-"));
  });
  afterEach(async () => {
    (rm as jest.Mock).mockReset().mockImplementation(actual.rm);
    await actual.rm(root, { recursive: true, force: true });
  });
  it("notifies once only after original consumer and owned directory removal actually complete", async () => {
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((r) => {
        enter = r;
      }),
      pending = new Promise<void>((r) => {
        release = r;
      }),
      closed = jest.fn();
    const task = withAttachmentUpload(
      Readable.from([Buffer.from("abc")]),
      3,
      async () => {
        enter();
        await pending;
        return "done";
      },
      { temporaryRoot: root, onActualClosed: closed } as any,
    );
    await entered;
    expect(closed).not.toHaveBeenCalled();
    expect(await readdir(root)).toHaveLength(1);
    release();
    await expect(task).resolves.toBe("done");
    expect(await readdir(root)).toEqual([]);
    expect(closed).toHaveBeenCalledTimes(1);
  });
  it("reports actual local cleanup even when original consumer rejects", async () => {
    const closed = jest.fn();
    await expect(
      withAttachmentUpload(
        Readable.from([Buffer.from("abc")]),
        3,
        async () => {
          throw Error("synthetic-consumer");
        },
        { temporaryRoot: root, onActualClosed: closed } as any,
      ),
    ).rejects.toThrow("synthetic-consumer");
    expect(await readdir(root)).toEqual([]);
    expect(closed).toHaveBeenCalledTimes(1);
  });
  it("never reports local closure when owned directory removal fails", async () => {
    (rm as jest.Mock).mockRejectedValueOnce(
      Error("synthetic-local-cleanup-failure"),
    );
    const closed = jest.fn();
    await expect(
      withAttachmentUpload(
        Readable.from([Buffer.from("abc")]),
        3,
        async () => 1,
        { temporaryRoot: root, onActualClosed: closed } as any,
      ),
    ).rejects.toThrow("synthetic-local-cleanup-failure");
    expect(closed).not.toHaveBeenCalled();
    expect(await readdir(root)).toHaveLength(1);
  });
  it("certifies no local allocation on pre-abort separately from delayed original body close", async () => {
    let finish!: () => void;
    const body = new Readable({
        read() {},
        destroy(e, cb) {
          finish = () => cb(e);
        },
      }),
      abort = new AbortController(),
      closed = jest.fn();
    abort.abort();
    await expect(
      withAttachmentUpload(body, 3, async () => 1, {
        temporaryRoot: root,
        signal: abort.signal,
        onActualClosed: closed,
      } as any),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(body.closed).toBe(false);
    finish();
    await new Promise<void>((r) => body.once("close", r));
    expect(await readdir(root)).toEqual([]);
  });
});
