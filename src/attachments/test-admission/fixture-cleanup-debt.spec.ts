import {
  runWithCleanupDebt,
  inspectFixtureCleanupDebt,
} from "../../../test/phase30/fixture-cleanup-debt";
it("keeps the original foreground rejection when original scratch cleanup refuses uncertain custody", async () => {
  const original = Error("PROCESSING_MEMORY_LIMIT"),
    cleanup = Error("NATIVE_SQL_ORIGINAL_SCRATCH_RETAINED");
  await expect(
    runWithCleanupDebt(
      async () => {
        throw original;
      },
      async () => {
        throw cleanup;
      },
    ),
  ).rejects.toBe(original);
  expect(inspectFixtureCleanupDebt(original)).toEqual([cleanup]);
});
it("reports cleanup failure if the operation itself succeeded", async () => {
  const cleanup = Error("NATIVE_SQL_ORIGINAL_SCRATCH_RETAINED");
  await expect(
    runWithCleanupDebt(
      async () => 1,
      async () => {
        throw cleanup;
      },
    ),
  ).rejects.toBe(cleanup);
});
it("waits for original cleanup without changing successful result identity", async () => {
  const result = {},
    close = jest.fn(async () => {});
  expect(await runWithCleanupDebt(async () => result, close)).toBe(result);
  expect(close).toHaveBeenCalledTimes(1);
});
