import { randomUUID } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { normalizeMessagePayload } from './message-context';
import { SendDirectMessageDto } from './messaging.dto';

it('preserves canonical DM text/context and ordered attachment IDs', () => {
  const ids = [randomUUID(), randomUUID()];
  expect(normalizeMessagePayload({text: '  Original text  ', attachmentIds: ids.map(id => id.toUpperCase())})).toEqual({text: 'Original text', context: null, attachmentIds: ids});
  expect(normalizeMessagePayload({text: 'Original text'})).not.toHaveProperty('attachmentIds');
  expect(() => normalizeMessagePayload({text: '', attachmentIds: ids})).toThrow(expect.objectContaining({code: 'MESSAGE_INVALID_TEXT'}));
});
it('rejects malformed, oversized, duplicate and null IDs through HTTP and direct repository boundaries', () => {
  for (const attachmentIds of [null, 'bad', ['bad'], Array(2).fill(randomUUID()), Array.from({length: 5}, () => randomUUID())]) {
    expect(validateSync(plainToInstance(SendDirectMessageDto, {clientMessageId: randomUUID(), text: 'Text', attachmentIds})).length).toBeGreaterThan(0);
    expect(() => normalizeMessagePayload({text: 'Text', attachmentIds})).toThrow(expect.objectContaining({code: 'MESSAGE_INVALID_ATTACHMENT'}));
  }
});
