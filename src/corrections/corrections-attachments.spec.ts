import { ConfigService } from '@nestjs/config';
import { CommunityService } from '../community/community.service';
import { InMemoryCommunityRepository } from '../community/community.repository';
import { InMemoryProfileRepository } from '../profile/profile.repository';
import { InMemoryIdentityRepository } from '../identity/identity.repository';
import { CommunityRateLimiter } from '../community/community.rate-limiter';
import { InMemoryCorrectionsRepository } from './corrections.repository';
import { CorrectionsService } from './corrections.service';
import { randomUUID } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateQuestionDto, CreateCorrectionRequestDto } from './corrections.dto';

describe('specialized Community attachment input', () => {
  const common = { languageCode: 'en', content: 'Synthetic question', originalText: 'I has a book.', correctionIntent: 'GRAMMAR' };
  for (const Dto of [CreateQuestionDto, CreateCorrectionRequestDto] as Array<new () => object>) {
    it(`${Dto.name} rejects malformed, duplicate, oversized and null attachment sets`, () => {
      for (const attachmentIds of [null, 'bad', ['bad'], Array(5).fill(0).map(() => randomUUID()), Array(2).fill(randomUUID())]) {
        expect(validateSync(plainToInstance(Dto, { ...common, attachmentIds })).length).toBeGreaterThan(0);
      }
    });
    it(`${Dto.name} accepts ordered UUIDs and old omitted/empty input`, () => {
      for (const attachmentIds of [undefined, [], [randomUUID(), randomUUID()]]) {
        expect(validateSync(plainToInstance(Dto, { ...common, attachmentIds }))).toHaveLength(0);
      }
    });
  }
});

async function fixture(enabled = false) {
 const repository = new InMemoryCommunityRepository(), profiles = new InMemoryProfileRepository(), identities = new InMemoryIdentityRepository();
 const user = await identities.createUser({ email: randomUUID()+'@specialized.invalid', displayName: 'Synthetic author', passwordHash: null, status: 'ACTIVE', emailVerifiedAt: new Date() });
 const rate = new CommunityRateLimiter(), corrections = new InMemoryCorrectionsRepository(repository);
 const config = new ConfigService({ auth: { accessSecret: 's'.repeat(32) }, attachments: { enabled, image: enabled, video: false, text: enabled } });
 const community = new CommunityService(repository, profiles, identities, rate, undefined, config);
 return { user, corrections, service: new CorrectionsService(corrections, community, profiles, identities, rate) };
}
for (const method of ['createQuestion', 'createCorrectionRequest'] as const) {
 const body = { languageCode: 'en', content: 'Synthetic question', originalText: 'I has a book.', correctionIntent: 'GRAMMAR', visibility: 'PRIVATE' };
 it(method+' rejects disabled attachments before creating any parent', async () => {
  const f=await fixture(), persist=jest.spyOn(f.corrections,method);
  await expect(f.service[method](f.user.id,{...body,attachmentIds:[randomUUID()]})).rejects.toMatchObject({response:{code:'ATTACHMENTS_UNAVAILABLE'}});
  expect(persist).not.toHaveBeenCalled();
 });
 it(method+' preserves legacy omission/empty arrays and rejects malformed direct calls', async () => {
  const f=await fixture();
  for(const extra of [{},{attachmentIds:[]}]) await expect(f.service[method](f.user.id,{...body,...extra})).resolves.toBeDefined();
  await expect(f.service[method](f.user.id,{...body,attachmentIds:['invalid']})).rejects.toMatchObject({code:'ATTACHMENT_INVALID_REQUEST'});
 });
 it(method+' forwards exact ordered IDs but never claims memory adapter binding', async () => {
  const f=await fixture(true), ids=[randomUUID(),randomUUID()], persist=jest.spyOn(f.corrections,method);
  await expect(f.service[method](f.user.id,{...body,attachmentIds:ids})).rejects.toMatchObject({response:{code:'ATTACHMENTS_UNAVAILABLE'}});
  expect(persist).toHaveBeenCalledWith(expect.objectContaining({attachmentIds:ids,permittedAttachmentFormats:['IMAGE','TEXT']}));
 });
}
