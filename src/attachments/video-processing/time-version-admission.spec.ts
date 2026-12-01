import { resolve } from "node:path";
import { createTimeVersionAdmission } from "./time-version-admission";
const options = () => ({
  owner: {}, channel: {}, signal: new AbortController().signal,
  deadline: performance.now() + 500,
  configuration: { processorsDirectory: resolve("/owned/processors"), brokerDirectory: resolve("/owned/broker"), brokerSha256: "a".repeat(64) },
  admitBroker: jest.fn(async () => performance.now() + 100),
  admitCommand: jest.fn(async () => performance.now() + 100),
});
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
it("binds an unused parent ticket to the real observer's no-dispatch receipt", async () => {
  const input = options(), manager = createTimeVersionAdmission(input), offer = manager.offerTime();
  expect(offer.request.kind).toBe("TIME_VERSION");
  expect(manager.hasUnsettled(offer.ticket)).toBe(true);
  manager.seal();
  const receipt = await manager.observeOriginal(offer.ticket);
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH");
  await tick();
  expect(manager.state).toBe("SEALED_CLOSED");
  expect(manager.hasUnsettled(offer.ticket)).toBe(false);
  expect(input.admitBroker).not.toHaveBeenCalled();
  expect(input.admitCommand).not.toHaveBeenCalled();
  expect(() => manager.offerTime()).toThrow();
});
it("keeps foreign tickets and copied receipts outside the original binding", async () => {
  const first = createTimeVersionAdmission(options()), second = createTimeVersionAdmission(options());
  const a = first.offerTime(), b = second.offerTime(); first.seal(); second.seal();
  const receipt = await first.observeOriginal(a.ticket);
  expect(() => second.inspectClosure(b.ticket, receipt)).toThrow();
  expect(() => first.inspectClosure(a.ticket, { ...receipt })).toThrow();
  expect(() => first.hasUnsettled({ ...a.ticket })).toThrow();
});
it("seals and retires the original unused invocation on a wrong request channel", async () => {
  const input = options(), manager = createTimeVersionAdmission(input), offer = manager.offerTime();
  await expect(manager.request({}, offer.request)).rejects.toThrow();
  const receipt = await manager.observeOriginal(offer.ticket); await tick();
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH");
  expect(manager.state).toBe("SEALED_CLOSED");
  expect(input.admitBroker).not.toHaveBeenCalled();
});

it("closes a real pre-dispatch host/artifact failure without invoking either fresh gate", async () => {
  const input = options(), manager = createTimeVersionAdmission(input), offer = manager.offerTime();
  await manager.request(input.channel, offer.request);
  await expect(manager.result(offer.ticket)).rejects.toThrow("PROCESSING_UNAVAILABLE");
  const receipt = await manager.observeOriginal(offer.ticket); await tick();
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH");
  expect(manager.state).toBe("SEALED_CLOSED");
  expect(input.admitBroker).not.toHaveBeenCalled();
  expect(input.admitCommand).not.toHaveBeenCalled();
});
