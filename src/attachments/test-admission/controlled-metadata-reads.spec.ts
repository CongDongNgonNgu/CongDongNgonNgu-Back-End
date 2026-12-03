import { createControlledMetadataModelFixture as fixture } from "../../../test/phase30/controlled-metadata-model.fixture";
import { handoffControlledMetadata } from "./controlled-attachment-reads";

it("uses a distinct original metadata context with no READ/provider/resource grant or new egress charges", async () => {
  const f = fixture(),
    context = (f.manager as any).issueMetadata(
      f.h,
      f.principal,
      f.abort.signal,
    );
  expect(f.candidate.egressBytes).toBe(0);
  expect(f.manager.owns(context)).toBe(false);
  const result = await (f.manager as any).runMetadata(
    context,
    f.h.attachmentId,
    f.domain,
  );
  expect(result).toEqual(f.value);
  expect(Object.isFrozen(result)).toBe(true);
  expect(f.domain.rate).toHaveBeenCalledTimes(1);
  f.abort.abort();
  await Promise.resolve();
  expect(f.manager.pendingTransfers).toBe(0);
});
it("rejects copied/foreign/reused metadata contexts and wrong attachment IDs before SQL projection", async () => {
  const f = fixture(),
    context = (f.manager as any).issueMetadata(
      f.h,
      f.principal,
      f.abort.signal,
    );
  await expect(
    (f.manager as any).runMetadata({ ...context }, f.h.attachmentId, f.domain),
  ).rejects.toThrow();
  await expect(
    (f.manager as any).runMetadata(
      context,
      "ffffffff-1111-4111-8111-111111111111",
      f.domain,
    ),
  ).rejects.toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
  await (f.manager as any).runMetadata(context, f.h.attachmentId, f.domain);
  await expect(
    (f.manager as any).runMetadata(context, f.h.attachmentId, f.domain),
  ).rejects.toThrow();
  f.abort.abort();
});
it("consumes exact context+DTO correlation once and sends only the original checked ApiSuccess bytes", async () => {
  const f = fixture(),
    context = f.manager.issueMetadata(f.h as any, f.principal, f.abort.signal),
    data = await f.manager.runMetadata(
      context,
      f.h.attachmentId,
      f.domain as any,
    ),
    send = jest.fn(async (_json: string) => {});
  await expect(
    handoffControlledMetadata({ ...data }, context, send),
  ).rejects.toThrow();
  await expect(
    handoffControlledMetadata(data, {} as any, send),
  ).rejects.toThrow();
  const first = handoffControlledMetadata(data, context, send);
  await expect(
    handoffControlledMetadata(data, context, send),
  ).rejects.toThrow();
  await first;
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({
    success: true,
    data: f.value,
    message: "OK",
  });
  expect(f.domain.rate).toHaveBeenCalledTimes(1);
  expect(f.manager.pendingTransfers).toBe(0);
});
it.each(["run-revoked", "expiry", "dto-change", "identity"])(
  "rejects %s at the original projection/header boundary",
  async (kind) => {
    const f = fixture(),
      context = f.manager.issueMetadata(
        f.h as any,
        f.principal,
        f.abort.signal,
      ),
      data = await f.manager.runMetadata(
        context,
        f.h.attachmentId,
        f.domain as any,
      ),
      send = jest.fn(async () => {});
    if (kind === "run-revoked") f.setRevoked();
    else if (kind === "expiry") f.expire();
    else if (kind === "dto-change")
      f.value.caption = "Changed after original projection";
    else
      f.domain.refresh.mockResolvedValue(
        "ffffffff-1111-4111-8111-111111111111",
      );
    await expect(
      handoffControlledMetadata(data, context, send),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(f.manager.pendingTransfers).toBe(0);
  },
);
it("retains an original pending projection after foreground cancellation and exposes no DTO", async () => {
  const f = fixture(),
    context = f.manager.issueMetadata(f.h as any, f.principal, f.abort.signal);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => (enter = r)),
    pending = new Promise<void>((r) => (release = r));
  f.domain.select.mockImplementation(async () => {
    enter();
    await pending;
    return f.value;
  });
  const original = f.manager.runMetadata(
    context,
    f.h.attachmentId,
    f.domain as any,
  );
  await entered;
  f.abort.abort();
  await expect(original).rejects.toThrow();
  expect(f.manager.pendingTransfers).toBe(1);
  release();
  await new Promise((r) => setImmediate(r));
  expect(f.manager.pendingTransfers).toBe(0);
});
it("retains the original HTTP response continuation after foreground cancellation", async () => {
  const f = fixture(),
    context = f.manager.issueMetadata(f.h as any, f.principal, f.abort.signal),
    data = await f.manager.runMetadata(
      context,
      f.h.attachmentId,
      f.domain as any,
    );
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => (enter = r)),
    pending = new Promise<void>((r) => (release = r));
  const original = handoffControlledMetadata(data, context, async () => {
    enter();
    await pending;
  });
  await entered;
  f.abort.abort();
  await expect(original).rejects.toThrow();
  expect(f.manager.pendingTransfers).toBe(1);
  release();
  await new Promise((r) => setImmediate(r));
  expect(f.manager.pendingTransfers).toBe(0);
});
