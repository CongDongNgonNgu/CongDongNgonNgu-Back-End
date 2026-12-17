import { AttachmentValidationError } from '../validation/validation-error';
import { Bits, type Box } from './binary';
import { parseAvcConfiguration, inspectAvcSample } from './avc';
import { syntheticMp4 } from './synthetic-fixtures';
function source() {
  const bytes = Buffer.from(syntheticMp4.videoOnly.base64, 'base64'), start = bytes.indexOf(Buffer.from('avcC')) - 4;
  const box: Box = { type: 'avcC', start, end: start + bytes.readUInt32BE(start), data: bytes.subarray(start + 8, start + bytes.readUInt32BE(start)), depth: 7 };
  const config = parseAvcConfiguration(box);
  const stsz = bytes.indexOf(Buffer.from('stsz')) - 4, mdat = bytes.indexOf(Buffer.from('mdat')) - 4;
  const sample = bytes.subarray(mdat + 8, mdat + 8 + bytes.readUInt32BE(stsz + 20));
  return { config, sample };
}
function configuration(sps: Buffer, pps: Buffer): Box {
  const prefix = Buffer.from([1, 66, 0xc0, 10, 0xff, 0xe1]), a = Buffer.alloc(2), b = Buffer.alloc(3); a.writeUInt16BE(sps.length); b[0] = 1; b.writeUInt16BE(pps.length, 1);
  const data = Buffer.concat([prefix, a, sps, b, pps]); return { type: 'avcC', start: 0, end: data.length + 8, data, depth: 7 };
}
function spsWithAspect(aspect: number, numerator = 1, denominator = 1): Buffer {
  let bits = '';
  const add = (value: number, count: number) => { bits += value.toString(2).padStart(count, '0'); };
  const ue = (value: number) => { const binary = (value + 1).toString(2); bits += '0'.repeat(binary.length - 1) + binary; };
  add(66, 8); add(0xc0, 8); add(10, 8); ue(0); ue(0); ue(2); ue(1); add(0, 1); ue(7); ue(4); add(1, 1); add(1, 1);
  add(1, 1); ue(0); ue(0); ue(0); ue(4); // 128x80 coded, 128x72 cropped, 4:2:0.
  add(1, 1); add(1, 1); add(aspect, 8);
  if (aspect === 255) { add(numerator, 16); add(denominator, 16); }
  add(0, 8); // overscan/video-signal/chroma-location/timing/HRD/pic-structure/restriction absent.
  add(1, 1); while (bits.length % 8) add(0, 1);
  const raw = Buffer.from(bits.match(/.{8}/g)!.map(value => parseInt(value, 2))), escaped: number[] = [];
  let zeros = 0;
  for (const byte of raw) { if (zeros >= 2 && byte <= 3) { escaped.push(3); zeros = 0; } escaped.push(byte); zeros = byte === 0 ? zeros + 1 : 0; }
  return Buffer.from([0x67, ...escaped]);
}
describe('AVC review regressions: exact RBSP termination and square VUI aspect', () => {
  it('bounds decoded allocation for a large VCL sample without accepting a malformed late escape', () => {
    const { config } = source();
    const ue = (value: number) => { const bits = (value + 1).toString(2); return '0'.repeat(bits.length - 1) + bits; };
    let header = ue(0) + ue(0) + ue(config.ppsId) + '1';
    while (header.length % 8) header += '0';
    const raw = Buffer.from(header.match(/.{8}/g)!.map(bits => parseInt(bits, 2)));
    const nal = Buffer.concat([Buffer.from([0x61]), raw, Buffer.alloc(1048576, 0x55)]);
    const frame = (bytes: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); return Buffer.concat([size, bytes]); };
    const valid = frame(nal), malformed = frame(Buffer.concat([nal, Buffer.from([0, 0, 3, 4])]));
    const original = Buffer.alloc;
    const observations: { allocated: number; result?: { seiUnits: number; keyframe: boolean }; error?: unknown }[] = [];
    // All fixture preparation and assertions stay outside these short synchronous windows.
    for (const sample of [valid, malformed]) {
      const observation: typeof observations[number] = { allocated: 0 };
      const allocation = jest.spyOn(Buffer, 'alloc').mockImplementation((size, fill, encoding) => {
        observation.allocated += size; return original(size, fill, encoding);
      });
      try { observation.result = inspectAvcSample(sample, config); }
      catch (error) { observation.error = error; }
      finally { allocation.mockRestore(); }
      observations.push(observation);
    }
    expect(observations[0].error).toBeUndefined();
    expect(observations[0].result).toEqual({ seiUnits: 0, keyframe: false });
    expect(observations[0].allocated).toBeLessThanOrEqual(6);
    expect(observations[1].result).toBeUndefined();
    expect(observations[1].error).toBeInstanceOf(AttachmentValidationError);
    expect(observations[1].allocated).toBeLessThanOrEqual(6);
  });
  it('accepts the full 47-bit VCL header and still rejects malformed escape tails beyond it', () => {
    const { config } = source();
    const ue = (value: number) => { const bits = (value + 1).toString(2); return '0'.repeat(bits.length - 1) + bits; };
    const header = ue(3599) + ue(7) + ue(255);
    expect(header).toHaveLength(47);
    const raw = Buffer.from((header + '1').match(/.{8}/g)!.map(bits => parseInt(bits, 2))), escaped: number[] = [];
    let zeroes = 0;
    for (const byte of raw) { if (zeroes >= 2 && byte <= 3) { escaped.push(3); zeroes = 0; } escaped.push(byte); zeroes = byte === 0 ? zeroes + 1 : 0; }
    const sample = (tail: number[]) => {
      const nal = Buffer.concat([Buffer.from([0x61, ...escaped]), Buffer.alloc(4096, 0x55), Buffer.from(tail)]);
      const length = Buffer.alloc(4); length.writeUInt32BE(nal.length); return Buffer.concat([length, nal]);
    };
    expect(inspectAvcSample(sample([]), { ...config, ppsId: 255 })).toEqual({ seiUnits: 0, keyframe: false });
    expect(() => inspectAvcSample(sample([]), { ...config, ppsId: 254 })).toThrow(AttachmentValidationError);
    for (const tail of [[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3], [0, 0, 3, 4], [0, 0, 3, 255]])
      expect(() => inspectAvcSample(sample(tail), { ...config, ppsId: 255 })).toThrow(AttachmentValidationError);
  });
  it('consumes only the stop bit and bits to the next byte boundary', () => {
    expect(() => new Bits(Buffer.from([0x80])).trailing()).not.toThrow();
    expect(() => new Bits(Buffer.from([0x80, 0, 0])).trailing()).toThrow(AttachmentValidationError);
    const unaligned = new Bits(Buffer.from([0x10])); unaligned.read(3); expect(() => unaligned.trailing()).not.toThrow();
  });
  it.each(['sps', 'pps'] as const)('rejects a complete appended zero byte after %s trailing bits', type => {
    const { config } = source();
    const sps = type === 'sps' ? Buffer.concat([config.sps, Buffer.from([0])]) : config.sps;
    const pps = type === 'pps' ? Buffer.concat([config.pps, Buffer.from([0])]) : config.pps;
    expect(() => parseAvcConfiguration(configuration(sps, pps))).toThrow(AttachmentValidationError);
  });
  it('rejects an appended zero byte after AUD trailing bits', () => {
    const { config, sample } = source();
    expect(() => inspectAvcSample(Buffer.concat([Buffer.from([0, 0, 0, 2, 9, 0x10]), sample]), config)).not.toThrow();
    expect(() => inspectAvcSample(Buffer.concat([Buffer.from([0, 0, 0, 3, 9, 0x10, 0]), sample]), config)).toThrow(AttachmentValidationError);
  });
  it('accepts only square VUI SAR, including equal positive Extended_SAR values', () => {
    const { config } = source();
    for (const [aspect, n, d] of [[1, 1, 1], [255, 1, 1], [255, 17, 17]]) expect(() => parseAvcConfiguration(configuration(spsWithAspect(aspect, n, d), config.pps))).not.toThrow();
    for (const aspect of [0, ...Array.from({ length: 15 }, (_, i) => i + 2), 17, 254]) expect(() => parseAvcConfiguration(configuration(spsWithAspect(aspect), config.pps))).toThrow(AttachmentValidationError);
    for (const [n, d] of [[4, 3], [16, 9], [0, 1], [1, 0]]) expect(() => parseAvcConfiguration(configuration(spsWithAspect(255, n, d), config.pps))).toThrow(AttachmentValidationError);
  });
});
