import { AttachmentFinalizeService } from "./attachment-finalize-service";
function fixture(status = true, cold = false, image = false) {
  const context = Object.freeze({}),
    dto = Object.freeze({ id: "attachment", state: "PENDING" }),
    signal = new AbortController().signal,
    refresh = jest.fn(async () => {});
  const producer = {
      owns: jest.fn((v: unknown) => !status && v === context),
      run: jest.fn(async () => dto),
    },
    statuses = {
      owns: jest.fn((v: unknown) => status && v === context),
      format: jest.fn(() => (image ? "IMAGE" : "TEXT")),
      run: jest.fn(async () => dto),
    };
  const service = new AttachmentFinalizeService(
    {} as any,
    {} as any,
    {
      enabled: !cold,
      text: !cold && !image,
      image: !cold && image,
      video: false,
    },
    {
      ...(image ? { controlledImages: producer } : { controlled: producer }),
      controlledStatuses: statuses,
    } as any,
  );
  const input = {
    actorId: "actor",
    attachmentId: "attachment",
    reauthorize: refresh,
    signal,
  };
  return { context, dto, signal, refresh, producer, statuses, service, input };
}
it("routes only an original STATUS context through its own executor with exact request correlation and restrictive signal", async () => {
  const f = fixture();
  await expect(f.service.finalize(f.input, f.context as any)).resolves.toBe(
    f.dto,
  );
  expect(f.statuses.run).toHaveBeenCalledWith(
    f.context,
    { actorId: "actor", attachmentId: "attachment" },
    f.refresh,
    f.signal,
  );
  expect(f.producer.run).not.toHaveBeenCalled();
});
it("preserves the original producer execution path", async () => {
  const f = fixture(false);
  await expect(f.service.finalize(f.input, f.context as any)).resolves.toBe(
    f.dto,
  );
  expect(f.producer.run).toHaveBeenCalledWith(
    f.context,
    { actorId: "actor", attachmentId: "attachment" },
    f.refresh,
    expect.any(Function),
  );
  expect(f.statuses.run).not.toHaveBeenCalled();
});
it("rejects a copied status context through original producer rejection, without a status fallback", async () => {
  const f = fixture();
  f.producer.run.mockRejectedValueOnce(Error("Attachments unavailable"));
  await expect(
    f.service.finalize(f.input, { ...f.context } as any),
  ).rejects.toThrow("Attachments unavailable");
  expect(f.statuses.run).not.toHaveBeenCalled();
});
it("does not bypass cold TEXT capabilities for a controlled status", async () => {
  const f = fixture(true, true);
  await expect(f.service.finalize(f.input, f.context as any)).rejects.toThrow(
    "Attachments unavailable",
  );
  expect(f.statuses.run).not.toHaveBeenCalled();
  expect(f.producer.run).not.toHaveBeenCalled();
});
it("rejects a status-only installation without its controlled producer executor", () => {
  expect(
    () =>
      new AttachmentFinalizeService(
        {} as any,
        {} as any,
        { enabled: true, text: true, image: false, video: false },
        {
          controlledStatuses: { owns: () => true, run: async () => ({}) },
        } as any,
      ),
  ).toThrow("Attachments unavailable");
});

it("routes original IMAGE STATUS under image capability without requiring TEXT capability", async () => {
  const f = fixture(true, false, true);
  await expect(f.service.finalize(f.input, f.context as any)).resolves.toBe(
    f.dto,
  );
  expect(f.statuses.format).toHaveBeenCalledWith(f.context);
  expect(f.statuses.run).toHaveBeenCalledTimes(1);
  expect(f.producer.run).not.toHaveBeenCalled();
});
it("rejects cold IMAGE STATUS before running its projection", async () => {
  const f = fixture(true, true, true);
  await expect(f.service.finalize(f.input, f.context as any)).rejects.toThrow();
  expect(f.statuses.run).not.toHaveBeenCalled();
});
