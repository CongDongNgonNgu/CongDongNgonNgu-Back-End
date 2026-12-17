import { Readable } from "node:stream";
import {
  createReadTransferObservation,
  admitReadTransfer,
  startReadTransfer,
  settleReadTransfer,
  readTransferBody,
} from "./read-transfer-observation";
it("retains debt for a present unsupported original SDK body even after actual send settlement", async () => {
  const abort = new AbortController(),
    o = createReadTransferObservation(abort.signal, async () => {});
  await admitReadTransfer(o.ticket);
  startReadTransfer(o.ticket);
  readTransferBody(o.ticket, {
    getReader() {
      throw Error("not an observed Node body");
    },
  });
  expect(()=>readTransferBody(o.ticket,Readable.from([]))).toThrow();
  settleReadTransfer(o.ticket);
  abort.abort();
  let closed = false;
  o.closed.then(() => (closed = true));
  await new Promise((r) => setImmediate(r));
  expect(closed).toBe(false);
});
it("retains the original send and late body through foreground abort until actual close", async () => {
  const controller = new AbortController(),
    admit = jest.fn(async () => {}),
    o = createReadTransferObservation(controller.signal, admit);
  await admitReadTransfer(o.ticket);
  startReadTransfer(o.ticket);
  controller.abort();
  let quiet = false;
  o.closed.then(() => (quiet = true));
  await Promise.resolve();
  expect(quiet).toBe(false);
  const body = new Readable({
    read() {},
    destroy(_e, done) {
      setImmediate(done);
    },
  });
  readTransferBody(o.ticket, body);
  settleReadTransfer(o.ticket);
  expect(quiet).toBe(false);
  await o.closed;
  expect(body.closed).toBe(true);
});
it("rejects copied and reused observation tickets before dispatch", async () => {
  const o = createReadTransferObservation(
    new AbortController().signal,
    async () => {},
  );
  await expect(admitReadTransfer({ ...o.ticket })).rejects.toThrow();
  await admitReadTransfer(o.ticket);
  startReadTransfer(o.ticket);
  expect(() => startReadTransfer(o.ticket)).toThrow();
  settleReadTransfer(o.ticket);
  await o.closed;
});
