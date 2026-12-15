import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreatePostDto, UpdatePostDto } from './community.dto';
import { CommunityService } from './community.service';
import { InMemoryCommunityRepository } from './community.repository';
import { InMemoryProfileRepository } from '../profile/profile.repository';
import { InMemoryIdentityRepository } from '../identity/identity.repository';
import { CommunityRateLimiter } from './community.rate-limiter';
const body = { postType: 'DISCUSSION', languageCode: 'en', content: 'Synthetic post', visibility: 'PUBLIC' };
async function fixture(enabled = false) {
 const repository = new InMemoryCommunityRepository(), profiles = new InMemoryProfileRepository(), identities = new InMemoryIdentityRepository();
 const user = await identities.createUser({ email: randomUUID()+'@community.invalid', displayName: 'Synthetic author', passwordHash: null, status: 'ACTIVE', emailVerifiedAt: new Date() });
 const config = new ConfigService({ auth: { accessSecret: 's'.repeat(32) }, attachments: { enabled, image: false, video: false, text: enabled } });
 return { repository, user, service: new CommunityService(repository, profiles, identities, new CommunityRateLimiter(), undefined, config) };
}
it('validates optional ordered unique bounded UUID attachments at the create boundary', () => {
 for (const attachmentIds of [null, 'bad', [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()], ['bad'], [body.content, body.content]]) {
  expect(validateSync(plainToInstance(CreatePostDto, { ...body, attachmentIds })).length).toBeGreaterThan(0);
 }
 for (const attachmentIds of [undefined, [], [randomUUID()]]) expect(validateSync(plainToInstance(CreatePostDto, { ...body, attachmentIds }))).toHaveLength(0);
});
it('keeps omitted and empty attachment sets on the existing disabled text-post path', async () => {
 for (const extra of [{}, {attachmentIds: []}]) {
  const f=await fixture();const post=await f.service.createPost(f.user.id,{...body,...extra});
  expect(post.content).toBe(body.content);expect(post).not.toHaveProperty('attachments');
 }
});
it('rejects nonempty attachments before persistence while global capability is disabled', async () => {
 const f=await fixture(),create=jest.spyOn(f.repository,'createPost');
 await expect(f.service.createPost(f.user.id,{...body,attachmentIds:[randomUUID()]} as CreatePostDto)).rejects.toMatchObject({response:{code:'ATTACHMENTS_UNAVAILABLE'}});
 expect(create).not.toHaveBeenCalled();
});
it('never pretends that the memory adapter binds attachment IDs', async () => {
 const f=await fixture(true);
 await expect(f.service.createPost(f.user.id,{...body,attachmentIds:[randomUUID()]} as CreatePostDto)).rejects.toMatchObject({response:{code:'ATTACHMENTS_UNAVAILABLE'}});
 expect((await f.repository.listPosts({limit:20})).items).toHaveLength(0);
});
it('rejects malformed IDs through direct service calls before creating any parent', async () => {
 const f=await fixture(true),create=jest.spyOn(f.repository,'createPost');
 await expect(f.service.createPost(f.user.id,{...body,attachmentIds:['bad']} as CreatePostDto)).rejects.toMatchObject({response:{code:'ATTACHMENT_INVALID_REQUEST'}});
 expect(create).not.toHaveBeenCalled();
});

it('validates a complete ordered replacement set at the parent edit boundary',()=>{
 for(const attachmentIds of [null,'bad',['bad'],Array(5).fill(0).map(()=>randomUUID()),Array(2).fill(randomUUID())])expect(validateSync(plainToInstance(UpdatePostDto,{attachmentIds})).length).toBeGreaterThan(0);
 for(const attachmentIds of [undefined,[],[randomUUID()]])expect(validateSync(plainToInstance(UpdatePostDto,{attachmentIds}))).toHaveLength(0);
});
it('rejects explicit attachment edits when disabled and never pretends memory persistence edits bindings',async()=>{
 for(const enabled of [false,true]){
  const f=await fixture(enabled),post=await f.service.createPost(f.user.id,body),update=jest.spyOn(f.repository,'updatePost');
  await expect(f.service.updatePost(post.id,f.user.id,{attachmentIds:[]})).rejects.toMatchObject({response:{code:'ATTACHMENTS_UNAVAILABLE'}});
  if(!enabled)expect(update).not.toHaveBeenCalled();
  expect((await f.repository.findPostById(post.id))!.content).toBe(body.content);
 }
});
