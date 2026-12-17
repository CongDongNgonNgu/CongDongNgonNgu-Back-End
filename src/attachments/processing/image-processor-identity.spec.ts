import * as Image from "./image-processor";
const original = (value: unknown) =>
  (Image as any).isOriginalImageProcessor?.(value) ?? false;
it("recognizes only actual successfully constructed ImageProcessor identity", async () => {
  const p = new Image.ImageProcessor();
  try {
    expect(original(p)).toBe(true);
  } finally {
    await p.shutdown();
  }
});
it.each(["prototype", "copy", "duck", "proxy", "foreign"])(
  "never grants original processor identity to %s",
  (kind) => {
    const p = new Image.ImageProcessor();
    const fake =
      kind === "prototype"
        ? Object.create(Image.ImageProcessor.prototype)
        : kind === "copy"
          ? { ...p }
          : kind === "duck"
            ? {
                process() {
                  throw Error("CALLED");
                },
              }
            : kind === "proxy"
              ? new Proxy(p, {
                  get() {
                    throw Error("GETTER");
                  },
                })
              : {};
    try {
      expect(original(fake)).toBe(false);
    } finally {
      void p.shutdown();
    }
  },
);
