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
