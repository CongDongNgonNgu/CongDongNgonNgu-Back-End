import { resolve } from "node:path";
import * as boundary from "./native-time-observer";
it.each(["createFfmpegVersionObserver", "createFfprobeVersionObserver"])("exports a fixed-purpose %s with original no-dispatch retirement", async factory => {
  const create = (boundary as any)[factory]; expect(typeof create).toBe("function");
  const observer = create({ processorsDirectory: resolve("/owned/processors"), brokerDirectory: resolve("/owned/broker"), brokerSha256: "a".repeat(64) });
  const invocation = observer.prepare({ signal: new AbortController().signal, deadline: performance.now() + 500, admitBroker: async () => performance.now() + 100, admitCommand: async () => performance.now() + 100 });
  observer.retire(invocation); const receipt = await observer.observeOriginal(invocation);
  expect(observer.inspectClosure(invocation, receipt)).toBe("NO_BROKER_DISPATCH");
  expect(observer.hasUnsettled(invocation)).toBe(false);
});
