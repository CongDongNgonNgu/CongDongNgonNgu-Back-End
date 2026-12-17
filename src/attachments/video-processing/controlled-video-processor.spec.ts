import * as adapter from "./controlled-video-processor";
it("exports the genuine controlled processor constructor and rejects structural processor startup", () => {
  expect(typeof adapter.ControlledVideoProcessor).toBe("function");
  expect(
    () =>
      new adapter.ControlledVideoProcessor({ worker: {}, native: {} } as any),
  ).toThrow();
});
