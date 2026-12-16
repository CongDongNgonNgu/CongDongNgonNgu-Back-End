import { parseCommunityAttachmentMetadata } from '../attachments/binding/community-attachment-edit';
import { AttachmentDraftConflict } from '../attachments/initiation/attachment-draft-repository';
import { AttachmentValidationError } from '../attachments/validation/validation-error';
import { AttachmentInitiationUnavailable } from '../attachments/initiation/attachment-initiation-repository';
import { AttachmentBindingError } from '../attachments/binding/attachment-binding';
import { AttachmentAuthorizationError } from '../attachments/authorization/attachment-authorization';
import { AttachmentPolicyError, type AttachmentFormat, type parseAttachmentCapabilities } from '../attachments/attachment-policy';
import { attachmentHttpError } from '../attachments/http/attachment-errors';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { normalizeCommunitySearch } from './community-search';
import type { CommunitySearchPosition } from './community-search';
import { CommunitySearchCursorCodec } from './community-search-cursor';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { IDENTITY_REPOSITORY } from '../identity/identity.module';
import type { IdentityRepository } from '../identity/identity.repository';
import type { UserRecord } from '../identity/identity.types';
import { PROFILE_REPOSITORY } from '../profile/profile.repository';
import type { LanguageCatalogRecord } from '../profile/profile.types';
import type { ProfileRepository } from '../profile/profile.repository';
import {
  MAX_COMMENT_CONTENT_LENGTH,
  MAX_POST_CONTENT_LENGTH,
  CommunityValidationError,
  normalizeCefrLevel,
  normalizeCommunityContent,
  normalizeCommunityTopic,
  normalizePostType,
  normalizeOptionalReportDetails,
  normalizeReactionType,
  normalizeReportCategory,
  normalizeReportTargetType,
  normalizeVisibility,
} from './community.normalization';
import { communityFailure } from './community.errors';
import {
  decodeCommunityCursor,
  encodeCommunityCursor,
} from './community.pagination';
import {
  COMMUNITY_REPOSITORY,
  CommunityRepositoryConflictError,
  type CommunityCommentListQuery,
  type CreateCommunityCommentInput,
  type CommunityPostListQuery,
  type CommunityRepository,
  type CreateCommunityPostInput,
  type UpdateCommunityPostInput,
} from './community.repository';
import type {
  CommunityCommentRecord,
  CommunityCommentThreadRecord,
  CommunityPostRecord,
  CommunityPostAttachment,
  CommunityPostCursor,
  CommunityReactionType,
  CommunityReportTargetType,
  CommunityVisibility,
} from './community.types';
import type {
  CreateCommentDto,
  CreatePostDto,
  ListCommentsQueryDto,
  ListPostsQueryDto,
  ReactionDto,
  ReportDto,
  SavedPostsQueryDto,
  UpdateCommentDto,
  UpdatePostDto,
} from './community.dto';
import { CommunityRateLimiter } from './community.rate-limiter';
import {
  createNotificationDomainEvent,
  NOTIFICATION_DOMAIN_EVENT_SINK,
  type NotificationDomainEventSink,
} from '../notifications/notification-event-integration';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

export interface CommunityAuthorResponse {
  id: string;
  displayName: string;
}

export interface CommunityLanguageResponse {
  code: string;
  slug: string;
  nativeName: string;
  englishName: string;
  vietnameseName: string;
  direction: 'ltr' | 'rtl';
}

export interface CommunityPostResponse {
  attachments?: CommunityPostAttachment[];
  id: string;
  author: CommunityAuthorResponse;
  targetLanguage: CommunityLanguageResponse;
  postType: CommunityPostRecord['postType'];
  content: string;
  cefrLevel: CommunityPostRecord['cefrLevel'];
  topic: string | null;
  visibility: CommunityVisibility;
  createdAt: Date;
  updatedAt: Date;
  editedAt: Date | null;
  canonicalPath: string | null;
  isShareable: boolean;
  isOwner: boolean;
  helpfulCount: number;
  viewerReacted: boolean;
  commentCount: number;
  isSaved: boolean;
}

export interface CommunityPostListResponse {
  items: CommunityPostResponse[];
  nextCursor: string | null;
}

export interface CommunityCommentResponse {
  id: string;
  author: CommunityAuthorResponse | null;
  parentCommentId: string | null;
  depth: 0 | 1;
  content: string | null;
  createdAt: Date;
  updatedAt: Date;
  editedAt: Date | null;
  isDeleted: boolean;
}

export interface CommunityCommentThreadResponse extends CommunityCommentResponse {
  replies: CommunityCommentResponse[];
  hasMoreReplies: boolean;
}

export interface CommunityCommentListResponse {
  items: CommunityCommentThreadResponse[];
  nextCursor: string | null;
}

export interface CommunityReactionResponse {
  postId: string;
  type: CommunityReactionType;
  reacted: boolean;
  helpfulCount: number;
}

export interface CommunitySaveResponse {
  postId: string;
  saved: boolean;
}

export interface CommunityShareResponse {
  postId: string;
  canonicalPath: string;
  isShareable: true;
}

@Injectable()
export class CommunityService {
  private readonly searchCursors: CommunitySearchCursorCodec;
  private readonly attachmentFormats: readonly AttachmentFormat[];
  constructor(
    @Inject(COMMUNITY_REPOSITORY)
    private readonly repository: CommunityRepository,
    @Inject(PROFILE_REPOSITORY) private readonly profiles: ProfileRepository,
    @Inject(IDENTITY_REPOSITORY)
    private readonly identities: IdentityRepository,
    private readonly rateLimiter: CommunityRateLimiter,
    @Optional()
    @Inject(NOTIFICATION_DOMAIN_EVENT_SINK)
    private readonly notificationEvents?: NotificationDomainEventSink,
    @Optional() config?: ConfigService,
  ) {
    const capability = config?.get<ReturnType<typeof parseAttachmentCapabilities>>('attachments');
    this.attachmentFormats = capability?.enabled === true ? (['IMAGE', 'VIDEO', 'TEXT'] as const).filter(format => capability[format.toLowerCase() as 'image' | 'video' | 'text'] === true) : [];
    const configuredSecret = config?.get<string>('auth.accessSecret');
    if (config && (!configuredSecret || configuredSecret.length < 32))
      throw new Error('Community search cursor secret is required');
    // Direct-construction unit adapters have no ConfigService or shared runtime.
    this.searchCursors = new CommunitySearchCursorCodec(
      configuredSecret ?? randomBytes(32).toString('hex'),
    );
  }

  /** Internal shared create policy for ordinary and specialized Community parents. */
  attachmentCreateOptions(attachmentIds: unknown): Pick<CreateCommunityPostInput, 'attachmentIds' | 'permittedAttachmentFormats'> {
    const ids = attachmentIds;
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 4 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))))
      return communityFailure('ATTACHMENT_INVALID_REQUEST', 'Attachment request is invalid');
    if (ids?.length && !this.attachmentFormats.length) throw attachmentHttpError(new AttachmentInitiationUnavailable());
    return ids?.length ? { attachmentIds: [...ids], permittedAttachmentFormats: this.attachmentFormats } : {};
  }

  async createPost(userId: string, input: CreatePostDto): Promise<CommunityPostResponse> {
    await this.requireActiveUser(userId);
    const normalized = await this.normalizePostInput(input, true);
    const attachmentOptions = this.attachmentCreateOptions(input.attachmentIds);
    this.consumeRate('post', userId, { limit: 10, windowMs: 15 * 60 * 1000 });
    let post: CommunityPostRecord;
    try {
      post = await this.repository.createPost({
        ...normalized,
        ...attachmentOptions,
        authorUserId: userId,
        createdAt: new Date(),
      });
    } catch (error) {
      if (error instanceof CommunityRepositoryConflictError) {
        return communityFailure(
          'COMMUNITY_LANGUAGE_UNAVAILABLE',
          'Language is not available',
          400,
        );
      }
      if (error instanceof AttachmentBindingError || error instanceof AttachmentAuthorizationError || error instanceof AttachmentPolicyError || error instanceof AttachmentInitiationUnavailable || error instanceof AttachmentDraftConflict || error instanceof AttachmentValidationError) throw attachmentHttpError(error);
      throw error;
    }
    return this.toPostResponseOrThrow(post, userId);
  }

  async listPosts(
    input: ListPostsQueryDto = {},
    viewerUserId: string | null = null,
  ): Promise<CommunityPostListResponse> {
    const filters = normalizeCommunitySearch(input);
    if (filters.languageCode)
      filters.languageCode = await this.requireActiveLanguage(
        filters.languageCode,
      );
    if (filters.savedByMe) {
      if (!viewerUserId)
        return communityFailure(
          'COMMUNITY_AUTH_REQUIRED',
          'Sign in to search saved posts',
          401,
        );
      await this.requireActiveUser(viewerUserId);
    }
    let before = input.cursor
      ? this.searchCursors.decode(input.cursor, filters, viewerUserId)
      : undefined;
    let lastScanned: CommunitySearchPosition | undefined;
    let hasMore = false;
    const items: CommunityPostResponse[] = [];
    // At most four SQL batches (<=200 scan rows). Projection revocations refill
    // boundedly and continuation always advances the encrypted last scan point.
    for (let batch = 0; batch < 4 && items.length < filters.limit; batch++) {
      const query: CommunityPostListQuery = {
        search: filters,
        searchActor: viewerUserId,
        searchBefore: before,
        limit: filters.limit - items.length,
      };
      const page = await this.repository.listPosts(query);
      hasMore = page.hasMore;
      if (!page.items.length) {
        hasMore = false;
        break;
      }
      lastScanned = page.items.at(-1)!.searchPosition;
      if (!lastScanned)
        return communityFailure(
          'COMMUNITY_SEARCH_RETRY',
          'Search is temporarily unavailable; please retry',
          503,
        );
      // One bounded fresh SQL eligibility check covers changed response/save ACL
      // as well as parent/language/authors before public projection.
      const current = await this.repository.listPosts({
        ...query,
        searchBefore: undefined,
        searchIds: page.items.map((post) => post.id),
        limit: page.items.length,
      });
      const readable = new Map(current.items.map((post) => [post.id, post]));
      for (const scanned of page.items) {
        const fresh = readable.get(scanned.id);
        if (!fresh) continue;
        const response = await this.toSearchPostResponse(fresh, viewerUserId);
        if (response && response.visibility === 'PUBLIC') items.push(response);
      }
      before = lastScanned;
      if (!hasMore) break;
    }
    return {
      items,
      nextCursor:
        hasMore && lastScanned
          ? this.searchCursors.encode(filters, viewerUserId, lastScanned)
          : null,
    };
  }

  async getPost(id: string, viewerUserId: string | null = null): Promise<CommunityPostResponse> {
    return this.getPostProjection(id,viewerUserId,true);
  }

  /** Internal context-card read: no attachment references leave this boundary. */
  async getPostForLearningContext(id: string, viewerUserId: string): Promise<Pick<CommunityPostResponse,'id'|'visibility'|'postType'|'targetLanguage'|'content'>> {
    const post=await this.getPostProjection(id,viewerUserId,false);
    return {id:post.id,visibility:post.visibility,postType:post.postType,targetLanguage:post.targetLanguage,content:post.content};
  }

  private async getPostProjection(id: string, viewerUserId: string | null, includeAttachmentReferences: boolean): Promise<CommunityPostResponse> {
    const post = await this.repository.findPostById(id);
    if (!post || post.moderationState !== 'ACTIVE') {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    if (post.visibility === 'PRIVATE' && post.authorUserId !== viewerUserId) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    return this.toPostResponseOrThrow(post, viewerUserId, includeAttachmentReferences);
  }

  async getShareLink(id: string): Promise<CommunityShareResponse> {
    const post = await this.repository.findPostById(id);
    if (!post || post.moderationState !== 'ACTIVE' || post.visibility !== 'PUBLIC') {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    const [language] = await this.profiles.findByCodes([post.targetLanguageCode]);
    const author = await this.identities.findUserById(post.authorUserId);
    if (!language?.active || !isActiveUser(author)) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    return {
      postId: post.id,
      canonicalPath: '/community/posts/' + post.id,
      isShareable: true,
    };
  }

  async updatePost(
    id: string,
    userId: string,
    input: UpdatePostDto,
  ): Promise<CommunityPostResponse> {
    const current = await this.requireMutablePost(id, userId);
    const normalized = await this.normalizePostUpdate(input);
    let metadata: ReturnType<typeof parseCommunityAttachmentMetadata>;
    try { metadata=parseCommunityAttachmentMetadata(input.attachmentMetadata); } catch(error) { throw attachmentHttpError(error); }
    if (input.attachmentIds !== undefined || metadata !== undefined) {
      this.attachmentCreateOptions(input.attachmentIds);
      if (!this.attachmentFormats.length) throw attachmentHttpError(new AttachmentInitiationUnavailable());
    }
    if (Object.keys(normalized).length === 0 && input.attachmentIds === undefined && metadata === undefined) {
      return communityFailure('COMMUNITY_UPDATE_EMPTY', 'At least one post field must be changed');
    }
    const now = new Date();
    const post = await this.repository.updatePost(id, {
      ...normalized,
      ...(this.attachmentFormats.length ? { attachmentActorId: userId, permittedAttachmentFormats: this.attachmentFormats, ...(metadata !== undefined ? {attachmentMetadata:metadata} : {}), ...(input.attachmentIds !== undefined ? { attachmentIds: [...input.attachmentIds] } : {}) } : {}),
      updatedAt: now,
      editedAt: now,
    }).catch(error => {
      if (error instanceof AttachmentBindingError || error instanceof AttachmentAuthorizationError || error instanceof AttachmentPolicyError || error instanceof AttachmentInitiationUnavailable || error instanceof AttachmentDraftConflict || error instanceof AttachmentValidationError) throw attachmentHttpError(error);
      throw error;
    });
    if (!post) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    void current;
    return this.toPostResponseOrThrow(post, userId);
  }

  async deletePost(id: string, userId: string): Promise<{ deleted: true }> {
    const current = await this.repository.findPostById(id);
    if (!current) return communityFailure('COMMUNITY_POST_NOT_FOUND', 'Post was not found', 404);
    if (current.moderationState === 'DELETED' && current.authorUserId === userId) {
      return { deleted: true };
    }
    if (current.moderationState !== 'ACTIVE') {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    if (current.visibility === 'PRIVATE' && current.authorUserId !== userId) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    if (current.authorUserId !== userId) {
      return communityFailure('COMMUNITY_FORBIDDEN', 'You do not own this post', 403);
    }
    await this.repository.softDeletePost(id, userId, new Date());
    return { deleted: true };
  }

  async createComment(
    postId: string,
    userId: string,
    input: CreateCommentDto,
  ): Promise<CommunityCommentResponse> {
    await this.requireActiveUser(userId);
    const post = await this.requireReadablePost(postId, userId);
    const content = this.normalize(() => normalizeCommunityContent(
      input.content,
      MAX_COMMENT_CONTENT_LENGTH,
    ));
    let parentCommentId: string | null = null;
    let parentComment: CommunityCommentRecord | null = null;
    let depth: 0 | 1 = 0;
    if (input.parentCommentId) {
      const parent = await this.repository.findCommentById(input.parentCommentId);
      if (
        !parent ||
        parent.postId !== postId ||
        parent.moderationState !== 'ACTIVE'
      ) {
        return communityFailure(
          'COMMUNITY_COMMENT_UNAVAILABLE',
          'Comment is not available',
          404,
        );
      }
      if (parent.depth === 1 || parent.parentCommentId !== null) {
        return communityFailure(
          'COMMUNITY_COMMENT_DEPTH_EXCEEDED',
          'Replies can only be one level deep',
        );
      }
      parentCommentId = parent.id;
      parentComment = parent;
      depth = 1;
    }
    this.consumeRate('comment', userId, { limit: 60, windowMs: 15 * 60 * 1000 });
    const comment = await this.repository.createComment({
      postId,
      authorUserId: userId,
      parentCommentId,
      depth,
      content,
      createdAt: new Date(),
    });
    await this.publishCommentNotification(post, comment, parentComment, userId);
    return this.toCommentResponseOrThrow(comment);
  }

  async listComments(
    postId: string,
    input: ListCommentsQueryDto = {},
    viewerUserId: string | null = null,
  ): Promise<CommunityCommentListResponse> {
    await this.requireReadablePost(postId, viewerUserId);
    const query: CommunityCommentListQuery = {
      postId,
      before: this.decodeCursor(input.cursor),
      limit: normalizeBoundedLimit(input.limit, 20, 20),
      replyLimit: 20,
    };
    const page = await this.repository.listCommentThreads(query);
    const items: CommunityCommentThreadResponse[] = [];
    for (const thread of page.items) {
      const comment = await this.toCommentResponse(thread.comment);
      if (!comment) continue;
      const replies: CommunityCommentResponse[] = [];
      for (const reply of thread.replies) {
        const response = await this.toCommentResponse(reply);
        if (response) replies.push(response);
      }
      if (thread.comment.moderationState === 'DELETED' && replies.length === 0) continue;
      items.push({
        ...comment,
        replies,
        hasMoreReplies: thread.hasMoreReplies,
      });
    }
    const cursorSource = page.items.at(-1)?.comment;
    return {
      items,
      nextCursor: page.hasMore && cursorSource
        ? encodeCommunityCursor({ createdAt: cursorSource.createdAt, id: cursorSource.id })
        : null,
    };
  }

  async updateComment(
    id: string,
    userId: string,
    input: UpdateCommentDto,
  ): Promise<CommunityCommentResponse> {
    const current = await this.requireMutableComment(id, userId);
    const content = this.normalize(() => normalizeCommunityContent(
      input.content,
      MAX_COMMENT_CONTENT_LENGTH,
    ));
    this.consumeRate('comment-edit', userId, { limit: 60, windowMs: 15 * 60 * 1000 });
    const now = new Date();
    const comment = await this.repository.updateComment(id, {
      content,
      updatedAt: now,
      editedAt: now,
    });
    if (!comment) {
      return communityFailure(
        'COMMUNITY_COMMENT_UNAVAILABLE',
        'Comment is not available',
        404,
      );
    }
    void current;
    return this.toCommentResponseOrThrow(comment);
  }

  async deleteComment(id: string, userId: string): Promise<{ deleted: true }> {
    await this.requireMutableComment(id, userId);
    await this.repository.softDeleteComment(id, userId, new Date());
    return { deleted: true };
  }

  async addReaction(
    postId: string,
    userId: string,
    input: ReactionDto,
  ): Promise<CommunityReactionResponse> {
    await this.requireActiveUser(userId);
    const post = await this.requireReadablePost(postId, userId);
    const type = this.normalize(() => normalizeReactionType(input.type));
    this.consumeRate('reaction', userId, { limit: 120, windowMs: 5 * 60 * 1000 });
    await this.repository.addReaction(userId, post.id, type, new Date());
    const summary = await this.repository.getPostInteractionSummary(post.id, userId);
    return {
      postId: post.id,
      type,
      reacted: summary.viewerReacted,
      helpfulCount: summary.helpfulCount,
    };
  }

  async removeReaction(
    postId: string,
    userId: string,
    typeInput: string,
  ): Promise<CommunityReactionResponse> {
    await this.requireActiveUser(userId);
    const post = await this.requireReadablePost(postId, userId);
    const type = this.normalize(() => normalizeReactionType(typeInput));
    this.consumeRate('reaction', userId, { limit: 120, windowMs: 5 * 60 * 1000 });
    await this.repository.removeReaction(userId, post.id, type);
    const summary = await this.repository.getPostInteractionSummary(post.id, userId);
    return {
      postId: post.id,
      type,
      reacted: summary.viewerReacted,
      helpfulCount: summary.helpfulCount,
    };
  }

  async savePost(postId: string, userId: string): Promise<CommunitySaveResponse> {
    await this.requireActiveUser(userId);
    const post = await this.requireReadablePost(postId, userId);
    this.consumeRate('save', userId, { limit: 120, windowMs: 15 * 60 * 1000 });
    await this.repository.savePost(userId, post.id, new Date());
    return { postId: post.id, saved: true };
  }

  async unsavePost(postId: string, userId: string): Promise<CommunitySaveResponse> {
    await this.requireActiveUser(userId);
    const post = await this.requireReadablePost(postId, userId);
    this.consumeRate('save', userId, { limit: 120, windowMs: 15 * 60 * 1000 });
    await this.repository.unsavePost(userId, post.id);
    return { postId: post.id, saved: false };
  }

  async listSavedPosts(
    input: SavedPostsQueryDto = {},
    viewerUserId: string,
  ): Promise<CommunityPostListResponse> {
    await this.requireActiveUser(viewerUserId);
    const page = await this.repository.listSavedPosts(viewerUserId, {
      before: this.decodeCursor(input.cursor),
      limit: normalizeBoundedLimit(input.limit, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
    });
    const items: CommunityPostResponse[] = [];
    for (const post of page.items) {
      const response = await this.toPostResponse(post, viewerUserId);
      if (response) items.push(response);
    }
    const cursorSource = page.items.at(-1);
    return {
      items,
      nextCursor: page.hasMore && cursorSource
        ? encodeCommunityCursor({ createdAt: cursorSource.createdAt, id: cursorSource.id })
        : null,
    };
  }

  async report(
    userId: string,
    input: ReportDto,
  ): Promise<{ submitted: true }> {
    await this.requireActiveUser(userId);
    const targetType = this.normalize(() => normalizeReportTargetType(input.targetType));
    const category = this.normalize(() => normalizeReportCategory(input.category));
    const details = this.normalize(() => normalizeOptionalReportDetails(input.details));
    this.consumeRate('report', userId, { limit: 10, windowMs: 60 * 60 * 1000 });
    if (await this.isReportTargetVisible(targetType, input.targetId, userId)) {
      await this.repository.createReport({
        reporterUserId: userId,
        targetType,
        targetId: input.targetId,
        category,
        details,
        createdAt: new Date(),
      });
    }
    return { submitted: true };
  }

  private async requireMutablePost(id: string, userId: string): Promise<CommunityPostRecord> {
    const post = await this.repository.findPostById(id);
    if (!post || post.moderationState !== 'ACTIVE') {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    if (post.visibility === 'PRIVATE' && post.authorUserId !== userId) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    if (post.authorUserId !== userId) {
      return communityFailure('COMMUNITY_FORBIDDEN', 'You do not own this post', 403);
    }
    return post;
  }

  private async requireReadablePost(
    id: string,
    viewerUserId: string | null,
  ): Promise<CommunityPostRecord> {
    const post = await this.repository.findPostById(id);
    if (
      !post ||
      post.moderationState !== 'ACTIVE' ||
      (post.visibility === 'PRIVATE' && post.authorUserId !== viewerUserId)
    ) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    const [language] = await this.profiles.findByCodes([post.targetLanguageCode]);
    const author = await this.identities.findUserById(post.authorUserId);
    if (!language?.active || !isActiveUser(author)) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    return post;
  }

  private async requireMutableComment(
    id: string,
    userId: string,
  ): Promise<CommunityCommentRecord> {
    const comment = await this.repository.findCommentById(id);
    if (!comment || comment.moderationState !== 'ACTIVE') {
      return communityFailure('COMMUNITY_COMMENT_UNAVAILABLE', 'Comment is not available', 404);
    }
    await this.requireReadablePost(comment.postId, userId);
    if (comment.authorUserId !== userId) {
      return communityFailure('COMMUNITY_FORBIDDEN', 'You do not own this comment', 403);
    }
    return comment;
  }

  private async isReportTargetVisible(
    targetType: CommunityReportTargetType,
    targetId: string,
    viewerUserId: string,
  ): Promise<boolean> {
    if (targetType === 'POST') {
      const post = await this.repository.findPostById(targetId);
      return Boolean(
        post &&
        post.moderationState === 'ACTIVE' &&
        (post.visibility === 'PUBLIC' || post.authorUserId === viewerUserId),
      );
    }
    const comment = await this.repository.findCommentById(targetId);
    if (!comment || comment.moderationState !== 'ACTIVE') return false;
    const post = await this.repository.findPostById(comment.postId);
    return Boolean(
      post &&
      post.moderationState === 'ACTIVE' &&
      (post.visibility === 'PUBLIC' || post.authorUserId === viewerUserId),
    );
  }

  private async publishCommentNotification(
    post: CommunityPostRecord,
    comment: CommunityCommentRecord,
    parentComment: CommunityCommentRecord | null,
    actorUserId: string,
  ): Promise<void> {
    const recipientUserId = parentComment?.authorUserId ?? post.authorUserId;
    if (recipientUserId === actorUserId || !this.notificationEvents) return;
    const recipient = await this.identities.findUserById(recipientUserId);
    if (!isActiveUser(recipient)) return;
    await this.notificationEvents.publish(createNotificationDomainEvent({
      eventId: comment.id,
      eventType: 'community.comment.created',
      aggregateType: 'COMMUNITY_COMMENT',
      aggregateId: comment.id,
      actor: { kind: 'USER', userId: actorUserId },
      recipientUserId,
      occurredAt: comment.createdAt,
      idempotencyKey: `community.comment.created:${comment.id}:v1`,
      target: {
        kind: 'COMMUNITY_POST',
        id: post.id,
        path: `/community/posts/${post.id}`,
      },
      variables: {
        commentKind: parentComment ? 'REPLY' : 'COMMENT',
      },
    }));
  }

  private async normalizePostInput(
    input: CreatePostDto,
    requireVisibility: boolean,
  ): Promise<CreateCommunityPostInput> {
    const postType = this.normalize(() => normalizePostType(input.postType));
    const targetLanguageCode = await this.requireActiveLanguage(input.languageCode);
    const content = this.normalize(() => normalizeCommunityContent(
      input.content,
      MAX_POST_CONTENT_LENGTH,
    ));
    const cefrLevel = this.normalize(() => normalizeCefrLevel(input.cefrLevel));
    const topic = this.normalize(() => normalizeCommunityTopic(input.topic));
    const visibility = requireVisibility
      ? this.normalize(() => normalizeVisibility(input.visibility))
      : 'PUBLIC';
    return {
      authorUserId: '',
      targetLanguageCode,
      postType,
      content,
      cefrLevel,
      topic,
      visibility,
      createdAt: new Date(),
    };
  }

  private async normalizePostUpdate(input: UpdatePostDto): Promise<UpdateCommunityPostInput> {
    const normalized: Partial<UpdateCommunityPostInput> = {};
    if (input.postType !== undefined) normalized.postType = this.normalize(() => normalizePostType(input.postType));
    if (input.languageCode !== undefined) {
      normalized.targetLanguageCode = await this.requireActiveLanguage(input.languageCode);
    }
    if (input.content !== undefined) {
      normalized.content = this.normalize(() => normalizeCommunityContent(
        input.content,
        MAX_POST_CONTENT_LENGTH,
      ));
    }
    if (input.cefrLevel !== undefined) {
      normalized.cefrLevel = this.normalize(() => normalizeCefrLevel(input.cefrLevel));
    }
    if (input.topic !== undefined) {
      normalized.topic = this.normalize(() => normalizeCommunityTopic(input.topic));
    }
    if (input.visibility !== undefined) {
      normalized.visibility = this.normalize(() => normalizeVisibility(input.visibility));
    }
    return normalized as UpdateCommunityPostInput;
  }

  private async toCommentResponseOrThrow(
    comment: CommunityCommentRecord,
  ): Promise<CommunityCommentResponse> {
    const response = await this.toCommentResponse(comment);
    if (!response) {
      return communityFailure('COMMUNITY_COMMENT_UNAVAILABLE', 'Comment is not available', 404);
    }
    return response;
  }

  private async toCommentResponse(
    comment: CommunityCommentRecord,
  ): Promise<CommunityCommentResponse | null> {
    if (comment.moderationState === 'HIDDEN') return null;
    const base = {
      id: comment.id,
      parentCommentId: comment.parentCommentId,
      depth: comment.depth,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
    };
    if (comment.moderationState === 'DELETED') {
      return {
        ...base,
        author: null,
        content: null,
        editedAt: null,
        isDeleted: true,
      };
    }
    const author = await this.identities.findUserById(comment.authorUserId);
    if (!isActiveUser(author)) {
      return {
        ...base,
        author: null,
        content: null,
        editedAt: null,
        isDeleted: true,
      };
    }
    return {
      ...base,
      author: { id: author.id, displayName: author.displayName },
      content: comment.content,
      editedAt: comment.editedAt,
      isDeleted: false,
    };
  }

  private async toPostResponseOrThrow(
    post: CommunityPostRecord,
    viewerUserId: string | null,
    includeAttachmentReferences = true,
  ): Promise<CommunityPostResponse> {
    const response = await this.toPostResponse(post, viewerUserId, includeAttachmentReferences);
    if (!response) {
      return communityFailure('COMMUNITY_POST_UNAVAILABLE', 'Post is not available', 404);
    }
    return response;
  }

  private async toSearchPostResponse(
    post: CommunityPostRecord,
    viewerUserId: string | null,
  ): Promise<CommunityPostResponse | null> {
    const projection = post.searchProjection;
    if (!projection) return this.toPostResponse(post, viewerUserId);
    if (post.visibility !== 'PUBLIC' || post.moderationState !== 'ACTIVE')
      return null;
    return {
      id: post.id,
      ...(this.attachmentFormats.length ? { attachments: await this.repository.listPostAttachments(post.id, viewerUserId, this.attachmentFormats) } : {}),
      author: {
        id: post.authorUserId,
        displayName: projection.authorDisplayName,
      },
      targetLanguage: projection.language,
      postType: post.postType,
      content: post.content,
      cefrLevel: post.cefrLevel,
      topic: post.topic,
      visibility: post.visibility,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      editedAt: post.editedAt,
      canonicalPath: '/community/posts/' + post.id,
      isShareable: true,
      isOwner: post.authorUserId === viewerUserId,
      helpfulCount: projection.interaction.helpfulCount,
      viewerReacted: projection.interaction.viewerReacted,
      commentCount: projection.interaction.commentCount,
      isSaved: projection.interaction.viewerSaved,
    };
  }

  private async toPostResponse(
    post: CommunityPostRecord,
    viewerUserId: string | null,
    includeAttachmentReferences = true,
  ): Promise<CommunityPostResponse | null> {
    const [language] = await this.profiles.findByCodes([post.targetLanguageCode]);
    const author = await this.identities.findUserById(post.authorUserId);
    if (!language?.active || !isActiveUser(author)) return null;
    if (
      post.moderationState !== 'ACTIVE' ||
      (post.visibility === 'PRIVATE' && post.authorUserId !== viewerUserId)
    ) {
      return null;
    }
    const summary = await this.repository.getPostInteractionSummary(post.id, viewerUserId);
    const isShareable = post.visibility === 'PUBLIC';
    return {
      id: post.id,
      ...(includeAttachmentReferences && this.attachmentFormats.length ? { attachments: await this.repository.listPostAttachments(post.id, viewerUserId, this.attachmentFormats) } : {}),
      author: { id: author.id, displayName: author.displayName },
      targetLanguage: toLanguageResponse(language),
      postType: post.postType,
      content: post.content,
      cefrLevel: post.cefrLevel,
      topic: post.topic,
      visibility: post.visibility,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      editedAt: post.editedAt,
      canonicalPath: isShareable ? '/community/posts/' + post.id : null,
      isShareable,
      isOwner: post.authorUserId === viewerUserId,
      helpfulCount: summary.helpfulCount,
      viewerReacted: summary.viewerReacted,
      commentCount: summary.commentCount,
      isSaved: summary.viewerSaved,
    };
  }

  private async requireActiveLanguage(input: unknown): Promise<string> {
    if (typeof input !== 'string') {
      return communityFailure('COMMUNITY_LANGUAGE_INVALID', 'Language code is invalid');
    }
    const code = input.normalize('NFKC').trim().toLowerCase();
    if (!/^[a-z]{2,35}(?:-[a-z0-9]{2,8})*$/.test(code)) {
      return communityFailure('COMMUNITY_LANGUAGE_INVALID', 'Language code is invalid');
    }
    const [language] = await this.profiles.findByCodes([code]);
    if (!language) {
      return communityFailure('COMMUNITY_LANGUAGE_UNKNOWN', 'Language is not available');
    }
    if (!language.active) {
      return communityFailure('COMMUNITY_LANGUAGE_INACTIVE', 'Language is not active');
    }
    return code;
  }

  private async requireActiveUser(userId: string): Promise<UserRecord> {
    const user = await this.identities.findUserById(userId);
    if (!isActiveUser(user)) {
      return communityFailure('COMMUNITY_AUTHOR_UNAVAILABLE', 'Account is not available', 403);
    }
    return user;
  }

  private decodeCursor(input: unknown): CommunityPostCursor | undefined {
    try {
      return decodeCommunityCursor(input);
    } catch (error) {
      if (error instanceof CommunityValidationError) {
        return communityFailure(error.code, 'Pagination cursor is invalid');
      }
      throw error;
    }
  }

  private normalize<T>(callback: () => T): T {
    try {
      return callback();
    } catch (error) {
      if (error instanceof CommunityValidationError) {
        return communityFailure(error.code, communityMessage(error.code));
      }
      throw error;
    }
  }

  private consumeRate(
    operation: string,
    actorId: string,
    rule: { limit: number; windowMs: number },
  ): void {
    if (!this.rateLimiter.consume(operation, actorId, rule)) {
      communityFailure('COMMUNITY_RATE_LIMITED', 'Please try again later', 429);
    }
  }
}

function normalizeLimit(value: number | undefined): number {
  return normalizeBoundedLimit(value, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
}

function normalizeBoundedLimit(
  value: number | undefined,
  fallback: number,
  maximum: number,
): number {
  const limit = value ?? fallback;
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum) {
    return communityFailure('COMMUNITY_INVALID_LIMIT', 'Page size is invalid');
  }
  return limit;
}

function isActiveUser(user: UserRecord | null): user is UserRecord {
  return Boolean(user && user.status === 'ACTIVE' && user.emailVerifiedAt);
}

function toLanguageResponse(language: LanguageCatalogRecord): CommunityLanguageResponse {
  return {
    code: language.code,
    slug: language.slug,
    nativeName: language.nativeName,
    englishName: language.englishName,
    vietnameseName: language.vietnameseName,
    direction: language.direction,
  };
}

function communityMessage(code: string): string {
  const messages: Record<string, string> = {
    COMMUNITY_CONTENT_INVALID: 'Post content is invalid',
    COMMUNITY_CONTENT_EMPTY: 'Post content cannot be empty',
    COMMUNITY_CONTENT_TOO_LONG: 'Post content is too long',
    COMMUNITY_TOPIC_INVALID: 'Topic is invalid',
    COMMUNITY_POST_TYPE_INVALID: 'Post type is invalid',
    COMMUNITY_CEFR_INVALID: 'CEFR level is invalid',
    COMMUNITY_VISIBILITY_INVALID: 'Visibility is invalid',
    COMMUNITY_REACTION_INVALID: 'Reaction type is invalid',
    COMMUNITY_REPORT_CATEGORY_INVALID: 'Report category is invalid',
    COMMUNITY_REPORT_TARGET_INVALID: 'Report target is invalid',
    COMMUNITY_COMMENT_UNAVAILABLE: 'Comment is not available',
    COMMUNITY_COMMENT_DEPTH_EXCEEDED: 'Replies can only be one level deep',
    COMMUNITY_INVALID_LIMIT: 'Page size is invalid',
    COMMUNITY_VALUE_INVALID: 'Community value is invalid',
  };
  return messages[code] ?? 'Community input is invalid';
}
