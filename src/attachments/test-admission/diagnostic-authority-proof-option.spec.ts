import * as fixture from "../../../test/phase30/controlled-media-finalize-http.fixture";
const mode = (value: unknown) =>
  (fixture as any).diagnosticAuthorityProofMode(value);
it("only exact explicit diagnostic authority proof modes are accepted", () => {
  expect(mode(undefined)).toBeUndefined();
  expect(mode({})).toBe("ORIGINAL");
  for (const value of ["ORIGINAL", "COPIED", "FOREIGN_MANAGER"])
    expect(mode({ mode: value })).toBe(value);
});
it.each([
  null,
  true,
  [],
  { mode: "ENABLED" },
  { mode: undefined },
  { mode: "ORIGINAL", enabled: true },
])("rejects malformed authority proof option %j before resources", (value) => {
  expect(() => mode(value)).toThrow("DIAGNOSTIC_AUTHORITY_PROOF_OPTION");
});
it("rejects inherited/accessor/proxy proof options without invoking hooks", () => {
  const get = jest.fn(() => {
    throw Error("HOOK");
  });
  for (const value of [
    Object.create({ mode: "ORIGINAL" }),
    Object.defineProperty({}, "mode", { enumerable: true, get }),
    new Proxy({ mode: "ORIGINAL" }, { get }),
  ])
    expect(() => mode(value)).toThrow("DIAGNOSTIC_AUTHORITY_PROOF_OPTION");
  expect(get).not.toHaveBeenCalled();
});
const retire = (error: unknown, close: () => Promise<void>) =>
  (fixture as any).rejectAfterMediaFixtureCleanup(error, close);
it("fixture setup cleanup preserves the original setup failure after actual close settles", async () => {
  const original = Error("SETUP"),
    close = jest.fn(async () => {});
  await expect(retire(original, close)).rejects.toBe(original);
  expect(close).toHaveBeenCalledTimes(1);
});
it("fixture setup cleanup reports both original failure and exact cleanup debt", async () => {
  const original = Error("SETUP"),
    debt = Error("ORIGINAL_CLOSE_PENDING");
  let failure: unknown;
  try {
    await retire(original, async () => {
      throw debt;
    });
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors).toEqual([original, debt]);
});
it("fixture setup never reports retirement while its exact original close promise remains pending", async () => {
  let release!: () => void;
  const pending = new Promise<void>((r) => {
      release = r;
    }),
    original = Error("SETUP");
  let rejected = false;
  const task = retire(original, () => pending);
  void task.catch(() => {
    rejected = true;
  });
  await Promise.resolve();
  expect(rejected).toBe(false);
  release();
  await expect(task).rejects.toBe(original);
});
