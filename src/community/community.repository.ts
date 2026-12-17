import type { CommunityAttachmentMetadataPatch } from '../attachments/binding/community-attachment-edit';
import type { AttachmentFormat } from '../attachments/attachment-policy';
import { AttachmentInitiationUnavailable } from '../attachments/initiation/attachment-initiation-repository';
import { communityFailure } from './community.errors';
import type { CommunitySearchFilters,CommunitySearchPosition } from './community-search';
import { randomUUID } from 'node:crypto';
import type {
  CommunityCefrLevel,
  CommunityCommentRecord,
  CommunityCommentThreadRecord,
  CommunityInteractionSummary,
  CommunityListResult,
  CommunityModerationState,
  CommunityPostCursor,
  CommunityPostRecord,
  CommunityPostAttachment,
  CommunityPostType,
  CommunityReactionType,
  CommunityReportInput,
  CommunityReportNoteRecord,
  CommunityReportRecord,
  CommunityReportState,
  CommunityReportTargetType,
  CommunityReportCategory,
  CommunityVisibility,
} from './community.types';

export const COMMUNITY_REPOSITORY = 'COMMUNITY_REPOSITORY';

export class CommunityRepositoryConflictError extends Error {
  constructor(message = 'Community record conflicts with existing data') {
    super(message);
    this.name = 'CommunityRepositoryConflictError';
  }
}

export interface CreateCommunityPostInput {
  attachmentIds?: readonly string[];
  /** Server configuration only; never copied from a request body. */
  permittedAttachmentFormats?: readonly AttachmentFormat[];
  authorUserId: string;
  targetLanguageCode: string;
  postType: CommunityPostType;
  content: string;
  cefrLevel: CommunityCefrLevel | null;
  topic: string | null;
  visibility: CommunityVisibility;
  createdAt: Date;
}

export interface UpdateCommunityPostInput {
  attachmentMetadata?:readonly CommunityAttachmentMetadataPatch[];
  attachmentIds?: readonly string[];
  permittedAttachmentFormats?: readonly AttachmentFormat[];
  attachmentActorId?: string;

  targetLanguageCode?: string;
  postType?: CommunityPostType;
  content?: string;
  cefrLevel?: CommunityCefrLevel | null;
  topic?: string | null;
  visibility?: CommunityVisibility;
  updatedAt: Date;
  editedAt: Date;
}

export interface CommunityPostListQuery {
  search?: CommunitySearchFilters;
  searchActor?: string | null;
  searchBefore?: CommunitySearchPosition;
  searchIds?: string[];
  languageCode?: string;
  before?: CommunityPostCursor;
  limit: number;
}

export interface CreateCommunityCommentInput {
  postId: string;
  authorUserId: string;
  parentCommentId: string | null;
  depth: 0 | 1;
  content: string;
  createdAt: Date;
}

export interface UpdateCommunityCommentInput {
  content: string;
  updatedAt: Date;
  editedAt: Date;
}

export interface CommunityCommentListQuery {
  postId: string;
  before?: CommunityPostCursor;
  limit: number;
  replyLimit: number;
}

export interface CommunityReportListQuery {
  state?: CommunityReportState;
  targetType?: CommunityReportTargetType;
  assignedToUserId?: string | null;
  limit: number;
}

export interface UpdateCommunityReportInput {
  assignedToUserId?: string | null;
  state?: CommunityReportState;
  resolutionReason?: string | null;
  updatedAt: Date;
}

export interface CommunityRepository {
  createPost(input: CreateCommunityPostInput): Promise<CommunityPostRecord>;
  listPostAttachments(postId: string, viewerUserId: string | null, formats: readonly AttachmentFormat[]): Promise<CommunityPostAttachment[]>;
  findPostById(id: string): Promise<CommunityPostRecord | null>;
  updatePost(id: string, input: UpdateCommunityPostInput): Promise<CommunityPostRecord | null>;
  softDeletePost(id: string, deletedByUserId: string, now: Date): Promise<CommunityPostRecord | null>;
  setPostModerationState(
    id: string,
    moderationState: CommunityModerationState,
    now: Date,
  ): Promise<CommunityPostRecord | null>;
  listPosts(query: CommunityPostListQuery): Promise<CommunityListResult<CommunityPostRecord>>;
  listSavedPosts(
    userId: string,
    query: CommunityPostListQuery,
  ): Promise<CommunityListResult<CommunityPostRecord>>;
  getPostInteractionSummary(
    postId: string,
    viewerUserId: string | null,
  ): Promise<CommunityInteractionSummary>;

  createComment(input: CreateCommunityCommentInput): Promise<CommunityCommentRecord>;
  findCommentById(id: string): Promise<CommunityCommentRecord | null>;
  updateComment(id: string, input: UpdateCommunityCommentInput): Promise<CommunityCommentRecord | null>;
  softDeleteComment(id: string, deletedByUserId: string, now: Date): Promise<CommunityCommentRecord | null>;
  setCommentModerationState(
    id: string,
    moderationState: CommunityModerationState,
    now: Date,
  ): Promise<CommunityCommentRecord | null>;
  listCommentThreads(
    query: CommunityCommentListQuery,
  ): Promise<CommunityListResult<CommunityCommentThreadRecord>>;

  addReaction(userId: string, postId: string, reactionType: CommunityReactionType, now: Date): Promise<void>;
  removeReaction(userId: string, postId: string, reactionType: CommunityReactionType): Promise<void>;
  savePost(userId: string, postId: string, now: Date): Promise<void>;
  unsavePost(userId: string, postId: string): Promise<void>;
  createReport(input: CommunityReportInput): Promise<CommunityReportRecord>;
  findReportById(id: string): Promise<CommunityReportRecord | null>;
  listReports(query: CommunityReportListQuery): Promise<CommunityListResult<CommunityReportRecord>>;
  countReports(query?: Omit<CommunityReportListQuery, 'limit'>): Promise<number>;
  updateReport(id: string, input: UpdateCommunityReportInput): Promise<CommunityReportRecord | null>;
  addReportNote(
    reportId: string,
    authorUserId: string,
    body: string,
    createdAt: Date,
  ): Promise<CommunityReportNoteRecord>;
  listReportNotes(reportId: string): Promise<CommunityReportNoteRecord[]>;
}

export class InMemoryCommunityRepository implements CommunityRepository {
  private readonly posts = new Map<string, CommunityPostRecord>();
  private readonly comments = new Map<string, CommunityCommentRecord>();
  private readonly reactions = new Map<string, Date>();
  private readonly savedPosts = new Map<string, Date>();
  private readonly reports = new Map<string, CommunityReportRecord>();
  private readonly reportKeys = new Map<string, string>();
  private readonly reportNotes = new Map<string, CommunityReportNoteRecord>();

  async createPost(input: CreateCommunityPostInput): Promise<CommunityPostRecord> {
    if (input.attachmentIds?.length) throw new AttachmentInitiationUnavailable();
    const record: CommunityPostRecord = {
      id: randomUUID(),
      authorUserId: input.authorUserId,
      targetLanguageCode: input.targetLanguageCode,
      postType: input.postType,
      content: input.content,
      cefrLevel: input.cefrLevel,
      topic: input.topic,
      visibility: input.visibility,
      moderationState: 'ACTIVE',
      createdAt: new Date(input.createdAt),
      updatedAt: new Date(input.createdAt),
      editedAt: null,
      deletedAt: null,
      deletedByUserId: null,
    };
    this.posts.set(record.id, record);
    return clonePost(record);
  }

  async listPostAttachments(_postId: string, _viewerUserId: string | null, _formats: readonly AttachmentFormat[]): Promise<CommunityPostAttachment[]> { return []; }

  async findPostById(id: string): Promise<CommunityPostRecord | null> {
    const post = this.posts.get(id);
    return post ? clonePost(post) : null;
  }

  async updatePost(id: string, input: UpdateCommunityPostInput): Promise<CommunityPostRecord | null> {
    if (input.attachmentIds !== undefined || input.attachmentMetadata !== undefined) throw new AttachmentInitiationUnavailable();
    const post = this.posts.get(id);
    if (!post) return null;
    if (input.targetLanguageCode !== undefined) post.targetLanguageCode = input.targetLanguageCode;
    if (input.postType !== undefined) post.postType = input.postType;
    if (input.content !== undefined) post.content = input.content;
    if (input.cefrLevel !== undefined) post.cefrLevel = input.cefrLevel;
    if (input.topic !== undefined) post.topic = input.topic;
    if (input.visibility !== undefined) post.visibility = input.visibility;
    post.updatedAt = new Date(input.updatedAt);
    post.editedAt = new Date(input.editedAt);
    return clonePost(post);
  }

  async softDeletePost(
    id: string,
    deletedByUserId: string,
    now: Date,
  ): Promise<CommunityPostRecord | null> {
    const post = this.posts.get(id);
    if (!post) return null;
    if (post.moderationState !== 'DELETED') {
      post.moderationState = 'DELETED';
      post.deletedAt = new Date(now);
      post.deletedByUserId = deletedByUserId;
      post.updatedAt = new Date(now);
    }
    return clonePost(post);
  }

  async setPostModerationState(
    id: string,
    moderationState: CommunityModerationState,
    now: Date,
  ): Promise<CommunityPostRecord | null> {
    const post = this.posts.get(id);
    if (!post) return null;
    post.moderationState = moderationState;
    post.updatedAt = new Date(now);
    if (moderationState === 'DELETED') {
      post.deletedAt = new Date(now);
    }
    return clonePost(post);
  }

  async listPosts(
    query: CommunityPostListQuery,
  ): Promise<CommunityListResult<CommunityPostRecord>> {
    const filters = query.search;
    // The memory adapter has no authoritative cross-domain response/identity
    // query port. Refuse new structured-state filters rather than invent state.
    if (filters?.responseState)
      return communityFailure(
        'COMMUNITY_SEARCH_RETRY',
        'Structured search requires database persistence',
        503,
      );
    const rows = [...this.posts.values()].filter(
      (post) =>
        post.visibility === 'PUBLIC' &&
        post.moderationState === 'ACTIVE' &&
        (!(filters?.languageCode ?? query.languageCode) ||
          post.targetLanguageCode ===
            (filters?.languageCode ?? query.languageCode)) &&
        (!filters?.q ||
          post.content
            .toLocaleLowerCase()
            .includes(filters.q.toLocaleLowerCase())) &&
        (!filters?.postType || post.postType === filters.postType) &&
        (!filters?.topic || post.topic === filters.topic) &&
        (!filters?.savedByMe ||
          Boolean(
            query.searchActor &&
            this.savedPosts.has(saveKey(query.searchActor, post.id)),
          )) &&
        (!query.searchIds || query.searchIds.includes(post.id)),
    );
    const positioned = await Promise.all(
      rows.map(async (post) => ({
        ...clonePost(post),
        searchPosition: {
          id: post.id,
          createdAt: post.createdAt.toISOString().replace('Z', '000Z'),
          helpfulCount:
            filters?.sort === 'USEFUL'
              ? (await this.getPostInteractionSummary(post.id, null))
                  .helpfulCount
              : 0,
        },
      })),
    );
    const compare = (a: CommunityPostRecord, b: CommunityPostRecord) =>
      (filters?.sort === 'USEFUL'
        ? b.searchPosition!.helpfulCount - a.searchPosition!.helpfulCount
        : 0) || compareNewestFirst(a, b);
    const items = positioned
      .filter((post) => {
        const before = query.searchBefore;
        if (!before) return isBeforeCursor(post, query.before);
        const current = post.searchPosition!;
        if (
          filters?.sort === 'USEFUL' &&
          current.helpfulCount !== before.helpfulCount
        )
          return current.helpfulCount < before.helpfulCount;
        return (
          current.createdAt < before.createdAt ||
          (current.createdAt === before.createdAt && post.id < before.id)
        );
      })
      .sort(compare);
    return page(items, query.limit);
  }

  async listSavedPosts(
    userId: string,
    query: CommunityPostListQuery,
  ): Promise<CommunityListResult<CommunityPostRecord>> {
    const items = [...this.posts.values()]
      .filter((post) => (
        post.moderationState === 'ACTIVE' &&
        (post.visibility === 'PUBLIC' || post.authorUserId === userId) &&
        this.savedPosts.has(saveKey(userId, post.id)) &&
        isBeforeCursor(post, query.before)
      ))
      .sort(compareNewestFirst);
    return page(items, query.limit);
  }

  async getPostInteractionSummary(
    postId: string,
    viewerUserId: string | null,
  ): Promise<CommunityInteractionSummary> {
    let helpfulCount = 0;
    for (const key of this.reactions.keys()) {
      const [, reactionPostId, reactionType] = key.split(':');
      if (reactionPostId === postId && reactionType === 'HELPFUL') helpfulCount += 1;
    }
    const commentCount = [...this.comments.values()]
      .filter((comment) => comment.postId === postId && comment.moderationState === 'ACTIVE')
      .length;
    return {
      helpfulCount,
      viewerReacted: viewerUserId
        ? this.reactions.has(reactionKey(viewerUserId, postId, 'HELPFUL'))
        : false,
      commentCount,
      viewerSaved: viewerUserId ? this.savedPosts.has(saveKey(viewerUserId, postId)) : false,
    };
  }

  async createComment(input: CreateCommunityCommentInput): Promise<CommunityCommentRecord> {
    const record: CommunityCommentRecord = {
      id: randomUUID(),
      postId: input.postId,
      authorUserId: input.authorUserId,
      parentCommentId: input.parentCommentId,
      depth: input.depth,
      content: input.content,
      moderationState: 'ACTIVE',
      createdAt: new Date(input.createdAt),
      updatedAt: new Date(input.createdAt),
      editedAt: null,
      deletedAt: null,
      deletedByUserId: null,
    };
    this.comments.set(record.id, record);
    return cloneComment(record);
  }

  async findCommentById(id: string): Promise<CommunityCommentRecord | null> {
    const comment = this.comments.get(id);
    return comment ? cloneComment(comment) : null;
  }

  async updateComment(
    id: string,
    input: UpdateCommunityCommentInput,
  ): Promise<CommunityCommentRecord | null> {
    const comment = this.comments.get(id);
    if (!comment) return null;
    comment.content = input.content;
    comment.updatedAt = new Date(input.updatedAt);
    comment.editedAt = new Date(input.editedAt);
    return cloneComment(comment);
  }

  async softDeleteComment(
    id: string,
    deletedByUserId: string,
    now: Date,
  ): Promise<CommunityCommentRecord | null> {
    const comment = this.comments.get(id);
    if (!comment) return null;
    if (comment.moderationState !== 'DELETED') {
      comment.moderationState = 'DELETED';
      comment.deletedAt = new Date(now);
      comment.deletedByUserId = deletedByUserId;
      comment.updatedAt = new Date(now);
    }
    return cloneComment(comment);
  }

  async setCommentModerationState(
    id: string,
    moderationState: CommunityModerationState,
    now: Date,
  ): Promise<CommunityCommentRecord | null> {
    const comment = this.comments.get(id);
    if (!comment) return null;
    comment.moderationState = moderationState;
    if (moderationState === 'DELETED') comment.deletedAt = new Date(now);
    comment.updatedAt = new Date(now);
    return cloneComment(comment);
  }

  async listCommentThreads(
    query: CommunityCommentListQuery,
  ): Promise<CommunityListResult<CommunityCommentThreadRecord>> {
    const topLevel = [...this.comments.values()]
      .filter((comment) => (
        comment.postId === query.postId &&
        comment.parentCommentId === null &&
        comment.moderationState !== 'HIDDEN' &&
        isBeforeCursor(comment, query.before)
      ))
      .sort(compareNewestFirst);
    const pageResult = page(topLevel, query.limit);
    const items = pageResult.items.map((comment) => {
      const allReplies = [...this.comments.values()]
        .filter((reply) => (
          reply.parentCommentId === comment.id &&
          reply.moderationState !== 'HIDDEN'
        ))
        .sort(compareOldestFirst);
      return {
        comment: cloneComment(comment),
        replies: allReplies.slice(0, query.replyLimit).map(cloneComment),
        hasMoreReplies: allReplies.length > query.replyLimit,
      };
    });
    return { items, hasMore: pageResult.hasMore };
  }

  async addReaction(
    userId: string,
    postId: string,
    reactionType: CommunityReactionType,
    now: Date,
  ): Promise<void> {
    const key = reactionKey(userId, postId, reactionType);
    if (!this.reactions.has(key)) this.reactions.set(key, new Date(now));
  }

  async removeReaction(userId: string, postId: string, reactionType: CommunityReactionType): Promise<void> {
    this.reactions.delete(reactionKey(userId, postId, reactionType));
  }

  async savePost(userId: string, postId: string, now: Date): Promise<void> {
    const key = saveKey(userId, postId);
    if (!this.savedPosts.has(key)) this.savedPosts.set(key, new Date(now));
  }

  async unsavePost(userId: string, postId: string): Promise<void> {
    this.savedPosts.delete(saveKey(userId, postId));
  }

  async createReport(input: CommunityReportInput): Promise<CommunityReportRecord> {
    const key = [
      input.reporterUserId,
      input.targetType,
      input.targetId,
      input.category,
    ].join(':');
    const existingId = this.reportKeys.get(key);
    if (existingId) return cloneReport(this.reports.get(existingId)!);
    const record: CommunityReportRecord = {
      id: randomUUID(),
      reporterUserId: input.reporterUserId,
      targetType: input.targetType,
      targetId: input.targetId,
      category: input.category,
      details: input.details,
      state: 'OPEN',
      assignedToUserId: null,
      resolutionReason: null,
      duplicateGroupKey: reportGroupKey(input.targetType, input.targetId, input.category),
      duplicateCount: 1,
      createdAt: new Date(input.createdAt),
      updatedAt: new Date(input.createdAt),
    };
    this.reports.set(record.id, record);
    this.reportKeys.set(key, record.id);
    return cloneReport(record);
  }

  async findReportById(id: string): Promise<CommunityReportRecord | null> {
    const report = this.reports.get(id);
    return report ? cloneReportWithCount(report, this.reports) : null;
  }

  async listReports(query: CommunityReportListQuery): Promise<CommunityListResult<CommunityReportRecord>> {
    const items = [...this.reports.values()]
      .filter((report) => (
        (!query.state || report.state === query.state) &&
        (!query.targetType || report.targetType === query.targetType) &&
        (query.assignedToUserId === undefined || report.assignedToUserId === query.assignedToUserId)
      ))
      .sort(compareReports)
      .map((report) => cloneReportWithCount(report, this.reports));
    return page(items, query.limit);
  }

  async countReports(query: Omit<CommunityReportListQuery, 'limit'> = {}): Promise<number> {
    return [...this.reports.values()].filter((report) => (
      (!query.state || report.state === query.state) &&
      (!query.targetType || report.targetType === query.targetType) &&
      (query.assignedToUserId === undefined || report.assignedToUserId === query.assignedToUserId)
    )).length;
  }

  async updateReport(
    id: string,
    input: UpdateCommunityReportInput,
  ): Promise<CommunityReportRecord | null> {
    const report = this.reports.get(id);
    if (!report) return null;
    if (input.assignedToUserId !== undefined) report.assignedToUserId = input.assignedToUserId;
    if (input.state !== undefined) report.state = input.state;
    if (input.resolutionReason !== undefined) report.resolutionReason = input.resolutionReason;
    report.updatedAt = new Date(input.updatedAt);
    return cloneReportWithCount(report, this.reports);
  }

  async addReportNote(
    reportId: string,
    authorUserId: string,
    body: string,
    createdAt: Date,
  ): Promise<CommunityReportNoteRecord> {
    const note: CommunityReportNoteRecord = {
      id: randomUUID(),
      reportId,
      authorUserId,
      body,
      createdAt: new Date(createdAt),
    };
    this.reportNotes.set(note.id, note);
    return cloneReportNote(note);
  }

  async listReportNotes(reportId: string): Promise<CommunityReportNoteRecord[]> {
    return [...this.reportNotes.values()]
      .filter((note) => note.reportId === reportId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .map(cloneReportNote);
  }
}

function page<T>(items: T[], limit: number): CommunityListResult<T> {
  return {
    items: items.slice(0, limit),
    hasMore: items.length > limit,
  };
}

function isBeforeCursor(
  record: { createdAt: Date; id: string },
  cursor: CommunityPostCursor | undefined,
): boolean {
  if (!cursor) return true;
  const recordTime = record.createdAt.getTime();
  const cursorTime = cursor.createdAt.getTime();
  return recordTime < cursorTime || (recordTime === cursorTime && record.id < cursor.id);
}

function compareNewestFirst(
  left: { createdAt: Date; id: string },
  right: { createdAt: Date; id: string },
): number {
  const timeDifference = right.createdAt.getTime() - left.createdAt.getTime();
  if (timeDifference !== 0) return timeDifference;
  return right.id.localeCompare(left.id);
}

function compareOldestFirst(
  left: { createdAt: Date; id: string },
  right: { createdAt: Date; id: string },
): number {
  const timeDifference = left.createdAt.getTime() - right.createdAt.getTime();
  if (timeDifference !== 0) return timeDifference;
  return left.id.localeCompare(right.id);
}

function reactionKey(userId: string, postId: string, reactionType: string): string {
  return userId + ':' + postId + ':' + reactionType;
}

function saveKey(userId: string, postId: string): string {
  return userId + ':' + postId;
}

function reportGroupKey(
  targetType: CommunityReportTargetType,
  targetId: string,
  category: CommunityReportCategory,
): string {
  return targetType + ':' + targetId + ':' + category;
}

function compareReports(left: CommunityReportRecord, right: CommunityReportRecord): number {
  const timeDifference = right.createdAt.getTime() - left.createdAt.getTime();
  return timeDifference !== 0 ? timeDifference : right.id.localeCompare(left.id);
}

function cloneReport(report: CommunityReportRecord): CommunityReportRecord {
  return {
    ...report,
    createdAt: new Date(report.createdAt),
    updatedAt: new Date(report.updatedAt),
  };
}

function cloneReportWithCount(
  report: CommunityReportRecord,
  reports: Map<string, CommunityReportRecord>,
): CommunityReportRecord {
  const duplicateCount = [...reports.values()].filter(
    (candidate) => candidate.duplicateGroupKey === report.duplicateGroupKey,
  ).length;
  return { ...cloneReport(report), duplicateCount };
}

function cloneReportNote(note: CommunityReportNoteRecord): CommunityReportNoteRecord {
  return { ...note, createdAt: new Date(note.createdAt) };
}

function clonePost(post: CommunityPostRecord): CommunityPostRecord {
  return {
    ...post,
    createdAt: new Date(post.createdAt),
    updatedAt: new Date(post.updatedAt),
    editedAt: post.editedAt ? new Date(post.editedAt) : null,
    deletedAt: post.deletedAt ? new Date(post.deletedAt) : null,
  };
}

function cloneComment(comment: CommunityCommentRecord): CommunityCommentRecord {
  return {
    ...comment,
    createdAt: new Date(comment.createdAt),
    updatedAt: new Date(comment.updatedAt),
    editedAt: comment.editedAt ? new Date(comment.editedAt) : null,
    deletedAt: comment.deletedAt ? new Date(comment.deletedAt) : null,
  };
}
