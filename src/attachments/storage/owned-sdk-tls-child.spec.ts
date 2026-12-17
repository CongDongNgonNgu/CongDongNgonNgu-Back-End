import { EventEmitter } from "node:events";
const {
  observeOriginalTlsChild,
} = require("../../../test/fixtures/sdk-loopback-tls/observe-child.cjs");
function child() {
  const value: any = new EventEmitter();
  value.stdout = new EventEmitter();
  value.stderr = new EventEmitter();
  value.kill = jest.fn(() => true);
  return value;
}
afterEach(() => jest.useRealTimers());
it("retains original error and scratch-cleanup boundary until the same child actually closes", async () => {
  jest.useFakeTimers();
  const original = child(),
    failure = Error("POSTSPAWN_ERROR");
  let terminal = false;
  const outcome = observeOriginalTlsChild(original);
  void outcome.then(
    () => {
      terminal = true;
    },
    () => {
      terminal = true;
    },
  );
  original.emit("error", failure);
  await Promise.resolve();
  expect(terminal).toBe(false);
  expect(original.kill).toHaveBeenCalledWith("SIGTERM");
  original.emit("close", 1);
  expect(await outcome).toMatchObject({ code: 1, errors: [failure] });
});
it("contains reentrant kill errors without granting closure or recursive kill, then joins actual close", async () => {
  jest.useFakeTimers();
  const original = child(),
    failure = Error("ORIGINAL_ERROR"),
    killFailure = Error("KILL_ERROR");
  original.kill.mockImplementation(() => {
    original.emit("error", killFailure);
    return false;
  });
  const outcome = observeOriginalTlsChild(original);
  let terminal = false;
  void outcome.then(
    () => {
      terminal = true;
    },
    () => {
      terminal = true;
    },
  );
  original.emit("error", failure);
  await Promise.resolve();
  expect(terminal).toBe(false);
  expect(original.kill).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(2000);
  expect(original.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
  expect(terminal).toBe(false);
  original.emit("close", null);
  expect((await outcome).errors).toEqual([failure, killFailure, killFailure]);
});
