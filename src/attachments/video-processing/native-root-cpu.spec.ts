import * as resource from "./video-resource-observation";
const parse = (raw: unknown) => (resource as any).strictNativeRootCpuObservation(raw);
it("retains detached immutable original-root CPU counters including zero", () => {
  const raw={rootUserCpuMicros:0,rootSystemCpuMicros:1234},value=parse(raw);
  expect(value).toEqual(raw);expect(Object.isFrozen(value)).toBe(true);
  raw.rootSystemCpuMicros=99;expect(value.rootSystemCpuMicros).toBe(1234);
});
it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER+1, "1", null, undefined])("rejects invalid original-root CPU counter %s", value => {
  for(const key of ["rootUserCpuMicros","rootSystemCpuMicros"])
    expect(()=>parse({rootUserCpuMicros:1,rootSystemCpuMicros:2,[key]:value})).toThrow("PROCESSING_UNAVAILABLE");
});
it("rejects counter-sum overflow without a rounded total", () => {
  expect(()=>parse({rootUserCpuMicros:Number.MAX_SAFE_INTEGER,rootSystemCpuMicros:1})).toThrow("PROCESSING_UNAVAILABLE");
  expect(parse({rootUserCpuMicros:Number.MAX_SAFE_INTEGER,rootSystemCpuMicros:0}).rootUserCpuMicros).toBe(Number.MAX_SAFE_INTEGER);
});
it("rejects accessors, extra/missing fields and inherited counter declarations", () => {
  let reads=0;const raw={rootSystemCpuMicros:1};Object.defineProperty(raw,"rootUserCpuMicros",{enumerable:true,get(){reads++;return 1;}});
  expect(()=>parse(raw)).toThrow("PROCESSING_UNAVAILABLE");expect(reads).toBe(0);
  for(const raw of [{rootUserCpuMicros:1},{rootUserCpuMicros:1,rootSystemCpuMicros:2,extra:0},Object.create({rootUserCpuMicros:1,rootSystemCpuMicros:2})])expect(()=>parse(raw)).toThrow("PROCESSING_UNAVAILABLE");
});
