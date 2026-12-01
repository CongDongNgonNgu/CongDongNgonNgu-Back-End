import * as boundary from "./video-command-admission";
const kinds = [
  "TIME_VERSION",
  "FFMPEG_VERSION",
  "FFPROBE_VERSION",
  "SOURCE_PROBE",
  "SOURCE_DECODE",
  "NORMALIZE",
  "OUTPUT_PROBE",
  "OUTPUT_DECODE",
  "THUMBNAIL",
  "THUMBNAIL_DECODE",
];
const create = (options: any): any =>
  (boundary as any).createVideoCommandAdmission(options);
function deferred<T = void>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
function fixture() {
  const owner = {},
    channel = {},
    controller = new AbortController(),
    close = new Map<
      object,
      {
        promise: Promise<void>;
        resolve: () => void;
        reject: (e: unknown) => void;
      }
    >(),
    gate = jest.fn(async () => performance.now() + 1000),
    send = jest.fn(() => {}),
    observe = jest.fn((ticket: object) => {
      const d = deferred();
      close.set(ticket, d);
      return d.promise;
    });
  const options = {
    owner,
    channel,
    signal: controller.signal,
    deadline: performance.now() + 2000,
    admit: gate,
    sendPermit: send,
    observeOriginalClose: observe,
    inspectOriginalClose: jest.fn(() => "COMMAND_CLOSED"),
  };
  const manager = create(options);
  return {
    owner,
    channel,
    controller,
    close,
    gate,
    send,
    observe,
    options,
    manager,
  };
}
it("exports the finite protocol factory", () =>
  expect(typeof (boundary as any).createVideoCommandAdmission).toBe(
    "function",
  ));
it("completes exactly ten ordered parent tickets only after each original close", async () => {
  const f = fixture();
  for (let i = 0; i < 10; i++) {
    const offer = f.manager.offerNext();
    expect(offer.request).toEqual({
      kind: kinds[i],
      sequence: i,
      nonce: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(Object.isFrozen(offer)).toBe(true);
    expect(Object.isFrozen(offer.request)).toBe(true);
    expect(Object.isFrozen(offer.ticket)).toBe(true);
    expect(f.observe).toHaveBeenLastCalledWith(offer.ticket);
    await f.manager.request(f.channel, offer.request);
    expect(f.send).toHaveBeenLastCalledWith(
      offer.ticket,
      expect.objectContaining(offer.request),
    );
    expect(f.manager.state).toBe("PROTOCOL_OPEN");
    f.close.get(offer.ticket)!.resolve();
    await tick();
  }
  expect(f.manager.state).toBe("PROTOCOL_COMPLETE");
  expect(() => f.manager.offerNext()).toThrow();
  expect(f.send).toHaveBeenCalledTimes(10);
});
it("reserves one offer and rejects another before original closure", () => {
  const f = fixture();
  f.manager.offerNext();
  expect(() => f.manager.offerNext()).toThrow();
  expect(f.send).not.toHaveBeenCalled();
});
it("consumes a matching request synchronously before a pending admission await", async () => {
  const f = fixture(),
    gate = deferred<number>();
  f.gate.mockImplementation(() => gate.promise);
  const offer = f.manager.offerNext(),
    first = f.manager.request(f.channel, offer.request);
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  gate.resolve(performance.now() + 1000);
  await expect(first).rejects.toThrow();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.manager.state).toBe("SEALED_PENDING");
});
it.each(["kind", "sequence", "nonce", "channel", "extra", "getter"])(
  "rejects %s without calling gate or permitting anything",
  async (key) => {
    const f = fixture(),
      offer = f.manager.offerNext(),
      raw = { ...offer.request };
    let reads = 0;
    if (key === "kind") raw.kind = "FFPROBE_VERSION";
    if (key === "sequence") raw.sequence = 1;
    if (key === "nonce") raw.nonce = "0".repeat(64);
    if (key === "extra") raw.command = "rm";
    if (key === "getter")
      Object.defineProperty(raw, "kind", {
        enumerable: true,
        get() {
          reads++;
          return "TIME_VERSION";
        },
      });
    await expect(
      f.manager.request(key === "channel" ? {} : f.channel, raw),
    ).rejects.toThrow();
    expect(reads).toBe(0);
    expect(f.gate).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.manager.state).toBe("SEALED_PENDING");
  },
);
it("seals synchronously while gate is pending and never sends its late fulfillment", async () => {
  const f = fixture(),
    gate = deferred<number>();
  f.gate.mockImplementation(() => gate.promise);
  const offer = f.manager.offerNext(),
    pending = f.manager.request(f.channel, offer.request);
  expect(f.manager.seal()).toBe("SEALED_PENDING");
  gate.resolve(performance.now() + 1000);
  await expect(pending).rejects.toThrow();
  f.close.get(offer.ticket)!.resolve();
  await tick();
  expect(f.manager.state).toBe("SEALED_PENDING");
  expect(f.send).not.toHaveBeenCalled();
  expect(() => f.manager.offerNext()).toThrow();
});
it.each([NaN, Infinity, "100", null])(
  "rejects invalid gate deadline %s without coercion",
  async (value) => {
    const f = fixture();
    f.gate.mockResolvedValue(value as number);
    const offer = f.manager.offerNext();
    await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  },
);
it("does not renew the original deadline after gate starvation", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  f.gate.mockImplementation(async () => {
    while (performance.now() < f.options.deadline + 1) {}
    return f.options.deadline;
  });
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  expect(f.send).not.toHaveBeenCalled();
});
it("retains a possibly sent original ticket after synchronous send acknowledgement failure", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  f.send.mockImplementation(() => {
    throw Error("private transport error");
  });
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow(
    "VIDEO_COMMAND_ADMISSION_UNAVAILABLE",
  );
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.manager.state).toBe("SEALED_PENDING");
  f.close.get(offer.ticket)!.resolve();
  await tick();
  expect(() => f.manager.offerNext()).toThrow();
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(1);
});
it("keeps original observer rejection sealed and never accepts child completion as advancement", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  await f.manager.request(f.channel, offer.request);
  await expect(
    f.manager.request(f.channel, { ...offer.request, completed: true }),
  ).rejects.toThrow();
  f.close.get(offer.ticket)!.reject(Error("unknown original close"));
  await tick();
  expect(f.manager.state).toBe("SEALED_PENDING");
  expect(() => f.manager.offerNext()).toThrow();
});
it("rejects an original close that arrives before any permit", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  f.close.get(offer.ticket)!.resolve();
  await tick();
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  expect(f.send).not.toHaveBeenCalled();
});
it("does not permit another manager for the same original owner", () => {
  const f = fixture();
  expect(() => create({ ...f.options, channel: {} })).toThrow();
});
it("captures constructor callbacks before asynchronous mutation and never invokes accessors", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  f.options.admit = jest.fn(async () => {
    throw Error("mutated");
  });
  f.options.sendPermit = jest.fn();
  await f.manager.request(f.channel, offer.request);
  expect(f.gate).toHaveBeenCalledTimes(1);
  expect(f.send).toHaveBeenCalledTimes(1);
  let reads = 0;
  const options = { ...f.options, owner: {} };
  Object.defineProperty(options, "admit", {
    enumerable: true,
    get() {
      reads++;
      return f.gate;
    },
  });
  expect(() => create(options)).toThrow();
  expect(reads).toBe(0);
});
it.each([NaN, Infinity, "100", 0])(
  "rejects constructor deadline %s",
  (value) => {
    const f = fixture();
    expect(() =>
      create({ ...f.options, owner: {}, deadline: value }),
    ).toThrow();
  },
);
it("abort seals a pending request before send and does not replace its original observer", async () => {
  const f = fixture(),
    gate = deferred<number>();
  f.gate.mockImplementation(() => gate.promise);
  const offer = f.manager.offerNext(),
    pending = f.manager.request(f.channel, offer.request);
  f.controller.abort();
  gate.resolve(performance.now() + 1000);
  await expect(pending).rejects.toThrow();
  expect(f.manager.state).toBe("SEALED_PENDING");
  expect(f.send).not.toHaveBeenCalled();
  expect(f.observe).toHaveBeenCalledTimes(1);
});

it("rejects synchronous cancellation inside the original submission hook without enabling another command", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  f.send.mockImplementation(() => f.controller.abort());
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.manager.state).toBe("SEALED_PENDING");
  f.close.get(offer.ticket)!.resolve();
  await tick();
  expect(() => f.manager.offerNext()).toThrow();
});
it("sends the equally or more restrictive original gate deadline without renewal", async () => {
  const f = fixture(),
    offer = f.manager.offerNext(),
    limit = performance.now() + 500;
  f.gate.mockResolvedValue(limit);
  await f.manager.request(f.channel, offer.request);
  expect(f.send).toHaveBeenCalledWith(offer.ticket, {
    ...offer.request,
    deadline: limit,
  });
});
it("rejects a gate that extends the original limit", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  f.gate.mockResolvedValue(f.options.deadline + 1);
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  expect(f.send).not.toHaveBeenCalled();
});
it("treats unknown original observer registration as retained, not closed", () => {
  const f = fixture(),
    options = {
      ...f.options,
      owner: {},
      observeOriginalClose: () => {
        throw Error("unknown observer registration");
      },
    },
    manager = create(options);
  expect(() => manager.offerNext()).toThrow();
  expect(manager.state).toBe("SEALED_PENDING");
  expect(() => manager.offerNext()).toThrow();
});
it.each(["extra", "missing", "null", "aborted", "getter"])(
  "rejects invalid constructor %s before invoking callbacks",
  (kind) => {
    const f = fixture();
    let reads = 0;
    const options: any = { ...f.options, owner: {} };
    if (kind === "extra") options.executable = "ffmpeg";
    if (kind === "missing") delete options.channel;
    if (kind === "null") options.owner = null;
    if (kind === "aborted") {
      const controller = new AbortController();
      controller.abort();
      options.signal = controller.signal;
    }
    if (kind === "getter")
      Object.defineProperty(options, "owner", {
        enumerable: true,
        get() {
          reads++;
          return {};
        },
      });
    expect(() => create(options)).toThrow();
    expect(reads).toBe(0);
    expect(f.observe).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  },
);

it("never promotes the tenth original close to COMPLETE after the immutable global deadline", async () => {
  const channel = {},
    deadline = performance.now() + 100,
    closes = new Map<object, ReturnType<typeof deferred<void>>>();
  const manager = create({
    owner: {},
    channel,
    signal: new AbortController().signal,
    deadline,
    admit: async () => deadline,
    sendPermit: () => {},
    inspectOriginalClose: () => "COMMAND_CLOSED",
    observeOriginalClose: (ticket: object) => {
      const close = deferred<void>();
      closes.set(ticket, close);
      return close.promise;
    },
  });
  let last: any;
  for (let i = 0; i < 10; i++) {
    const offer = manager.offerNext();
    await manager.request(channel, offer.request);
    if (i < 9) {
      closes.get(offer.ticket)!.resolve();
      await tick();
    } else last = offer;
  }
  while (performance.now() <= deadline + 1) {}
  closes.get(last.ticket)!.resolve();
  await tick();
  expect(manager.state).toBe("SEALED_CLOSED");
  expect(() => manager.offerNext()).toThrow();
});

it("settles historical send uncertainty only through the same original close without reopening dispatch", async () => {
  const f = fixture(),
    offer = f.manager.offerNext();
  f.send.mockImplementation(() => {
    throw Error("submission acknowledgement unknown");
  });
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  expect(f.manager.state).toBe("SEALED_PENDING");
  f.close.get(offer.ticket)!.resolve();
  await tick();
  expect(f.manager.state).toBe("SEALED_CLOSED");
  expect(() => f.manager.offerNext()).toThrow();
  await expect(f.manager.request(f.channel, offer.request)).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.observe).toHaveBeenCalledTimes(1);
});

it.each(["NO_BROKER_DISPATCH", "NO_COMMAND_FORK"])("retires %s without authorizing the next command", async kind => {
  const f = fixture(), offer = f.manager.offerNext();
  f.options.inspectOriginalClose.mockReturnValue(kind);
  f.close.get(offer.ticket)!.resolve();
  await tick();
  expect(f.options.inspectOriginalClose).toHaveBeenCalledWith(offer.ticket, undefined);
  expect(f.manager.state).toBe("SEALED_CLOSED");
  expect(() => f.manager.offerNext()).toThrow();
  expect(f.send).not.toHaveBeenCalled();
});
it("retains an unrecognized original receipt instead of treating resolution as closure", async () => {
  const f = fixture(), offer = f.manager.offerNext();
  f.options.inspectOriginalClose.mockReturnValue("FORGED");
  f.close.get(offer.ticket)!.resolve();
  await tick();
  expect(f.manager.state).toBe("SEALED_PENDING");
  expect(() => f.manager.offerNext()).toThrow();
});

it("holds a denied original command receipt while its original gate is still pending", async () => {
  const f = fixture(), offer = f.manager.offerNext(), pending = deferred<number>();
  f.gate.mockImplementation(() => pending.promise);
  const request = f.manager.request(f.channel, offer.request);
  f.options.inspectOriginalClose.mockReturnValue("NO_COMMAND_FORK");
  f.close.get(offer.ticket)!.resolve(); await tick();
  expect(f.manager.state).toBe("SEALED_PENDING");
  pending.resolve(performance.now() + 100);
  await expect(request).rejects.toThrow();
  expect(f.manager.state).toBe("SEALED_CLOSED");
  expect(f.send).not.toHaveBeenCalled();
});
it("retains a rejected original capability inspector without an unhandled promise", async () => {
  const f = fixture(), offer = f.manager.offerNext();
  f.options.inspectOriginalClose.mockImplementation(() => { throw Error("foreign capability"); });
  f.close.get(offer.ticket)!.resolve(); await tick();
  expect(f.manager.state).toBe("SEALED_PENDING");
});
