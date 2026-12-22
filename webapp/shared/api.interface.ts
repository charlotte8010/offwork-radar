/* 前后端共享的类型定义 */

export const RADAR_SECTIONS = ['standup', 'todo'] as const;
export type RadarSection = (typeof RADAR_SECTIONS)[number];
export const isRadarSection = (v: string): v is RadarSection =>
  (RADAR_SECTIONS as readonly string[]).includes(v);

export const RADAR_PRIORITIES = ['high', 'medium', 'low'] as const;
export type RadarPriority = (typeof RADAR_PRIORITIES)[number];
export const isRadarPriority = (v: string): v is RadarPriority =>
  (RADAR_PRIORITIES as readonly string[]).includes(v);

export interface CoreGroupInfo {
  name: string;
  reason: string;
}

export interface RadarImageRef {
  key: string;
  path: string;
  label: string;
  sender: string;
  time: string;
  messageUrl?: string;
  downloadUrl?: string;
}

export interface RadarMetaDto {
  lastRunDisplay: string;
  windowLabel: string;
  coreGroups: CoreGroupInfo[];
}

export interface RadarItemDto {
  id: string;
  itemKey: string;
  section: RadarSection;
  title: string;
  category: string;
  subTag: string;
  priority: RadarPriority;
  dueDate: string;
  prepare: string;
  askWho: string;
  isSelfPromise: boolean;
  sourceLabel: string;
  sourceUrl: string;
  sourceContext: string;
  sourceImages: RadarImageRef[];
  topicId: string | null;
  done: boolean;
  onHold: boolean;
  pinned: boolean;
  createdDate: string;
  createdAt: string;
  updatedAt: string;
}

export const TOPIC_STATUSES = ['active', 'blocked', 'on_hold', 'done', 'suggested'] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];
export const isTopicStatus = (v: string): v is TopicStatus =>
  (TOPIC_STATUSES as readonly string[]).includes(v);

export const TOPIC_CONTACT_ROLES = ['前端', '后端', '教研', 'UI', '产品', '投放'] as const;

export interface TopicContact {
  role: string;
  name: string;
}

export const TOPIC_LOG_SOURCES = ['feishu', 'manual', 'todo_done'] as const;
export type TopicLogSource = (typeof TOPIC_LOG_SOURCES)[number];
export const isTopicLogSource = (v: string): v is TopicLogSource =>
  (TOPIC_LOG_SOURCES as readonly string[]).includes(v);

export interface TopicLogDto {
  id: string;
  logKey: string;
  topicId: string;
  logDate: string;
  content: string;
  sourceType: TopicLogSource;
  sourceLabel: string;
  sourceUrl: string;
  sourceContext: string;
  sourceImages: RadarImageRef[];
  createdAt: string;
  updatedAt: string;
}

export interface TopicDto {
  id: string;
  topicKey: string;
  name: string;
  category: string;
  status: TopicStatus;
  summary: string;
  owners: string;
  leadOwner: string;
  contacts: TopicContact[];
  lastActivityDate: string;
  parentId: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  logs: TopicLogDto[];
}

export interface BoardResponse {
  meta: RadarMetaDto;
  standup: RadarItemDto[];
  todos: RadarItemDto[];
  categories: string[];
  topics: TopicDto[];
}

export interface CreateRadarItemRequest {
  section: RadarSection;
  title: string;
  category?: string;
  subTag?: string;
  priority?: RadarPriority;
  dueDate?: string;
  prepare?: string;
  askWho?: string;
  topicId?: string | null;
}

export interface UpdateRadarItemRequest {
  done?: boolean;
  onHold?: boolean;
  pinned?: boolean;
  title?: string;
  category?: string;
  subTag?: string;
  priority?: RadarPriority;
  dueDate?: string;
  prepare?: string;
  askWho?: string;
  topicId?: string | null;
}

export interface RestoreRadarItemRequest {
  itemKey: string;
  section: RadarSection;
  title: string;
  category: string;
  subTag: string;
  priority: RadarPriority;
  dueDate: string;
  prepare: string;
  askWho: string;
  isSelfPromise: boolean;
  sourceLabel: string;
  sourceUrl: string;
  sourceContext?: string;
  sourceImages?: RadarImageRef[];
  topicId?: string | null;
  done: boolean;
  onHold?: boolean;
  createdDate: string;
}

export interface DeleteRadarItemResponse {
  ok: boolean;
  id: string;
}

export interface CategoriesResponse {
  categories: string[];
}

export interface CreateCategoryRequest {
  name: string;
}

export interface RenameCategoryRequest {
  newName: string;
}

export interface DeleteCategoryResponse {
  categories: string[];
  fallbackCategory: string;
  movedItemIds: string[];
  removedName: string;
  removedIndex: number;
}

export interface RestoreCategoryRequest {
  name: string;
  index: number;
  itemIds: string[];
}

export const SYNC_REQUEST_STATUSES = ['idle', 'pending', 'running', 'done', 'error'] as const;
export type SyncRequestStatus = (typeof SYNC_REQUEST_STATUSES)[number];
export const isSyncRequestStatus = (v: string): v is SyncRequestStatus =>
  (SYNC_REQUEST_STATUSES as readonly string[]).includes(v);

export interface SyncStatusDto {
  requestId: string;
  status: SyncRequestStatus;
  requestedAt: string;
  startedAt: string;
  finishedAt: string;
  message: string;
}

export interface CreateTopicRequest {
  name: string;
  category?: string;
  status?: TopicStatus;
  summary?: string;
  owners?: string;
  leadOwner?: string;
  contacts?: TopicContact[];
  parentId?: string | null;
}

export interface UpdateTopicRequest {
  name?: string;
  category?: string;
  status?: TopicStatus;
  summary?: string;
  owners?: string;
  leadOwner?: string;
  contacts?: TopicContact[];
  lastActivityDate?: string;
  parentId?: string | null;
  pinned?: boolean;
}

export interface MergeTopicRequest {
  targetTopicId: string;
}

export interface ReorderTopicRequest {
  topicId: string;
  parentId?: string | null;
  orderedIds: string[];
  pinned?: boolean;
}

export interface ReorderTopicResponse {
  ok: boolean;
  topic: TopicDto;
}

export interface DeleteTopicResponse {
  ok: boolean;
  id: string;
}

export interface CreateTopicLogRequest {
  logDate?: string;
  content: string;
  sourceType?: TopicLogSource;
}

export interface UpdateTopicLogRequest {
  logDate?: string;
  content?: string;
}

export interface DeleteTopicLogResponse {
  ok: boolean;
  id: string;
}

export const LLM_PROVIDERS = ['auto', 'openai_compatible', 'claude_cli', 'rule'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];
export const isLlmProvider = (v: string): v is LlmProvider =>
  (LLM_PROVIDERS as readonly string[]).includes(v);

export interface LlmSiteDto {
  id: string;
  name: string;
  apiBase: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
}

export interface UpsertLlmSiteRequest {
  id: string;
  name: string;
  apiBase: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface LlmConfigDto {
  provider: LlmProvider;
  apiBase: string;
  model: string;
  timeoutSec: number;
  hasApiKey: boolean;
  apiKeyMasked: string;
  updatedAt: string;
  activeSiteId: string;
  customSites: LlmSiteDto[];
}

export interface UpdateLlmConfigRequest {
  provider?: LlmProvider;
  apiBase?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string;
  timeoutSec?: number;
  activeSiteId?: string;
  customSites?: UpsertLlmSiteRequest[];
}

export interface TestLlmConfigRequest {
  apiBase?: string;
  apiKey?: string;
  siteId?: string;
  model?: string;
  timeoutSec?: number;
}

export interface FetchLlmModelsRequest {
  apiBase?: string;
  apiKey?: string;
  siteId?: string;
  timeoutSec?: number;
}

export interface FetchLlmModelsResponse {
  ok: boolean;
  models: string[];
  endpoint: string;
  latencyMs: number;
  message: string;
}

export interface TestLlmConfigResponse {
  ok: boolean;
  latencyMs: number;
  endpoint: string;
  model: string;
  reply: string;
  message: string;
}

export const TOPIC_SCAN_STATUSES = ['idle', 'pending', 'running', 'done', 'error'] as const;
export type TopicScanStatus = (typeof TOPIC_SCAN_STATUSES)[number];
export const isTopicScanStatus = (v: string): v is TopicScanStatus =>
  (TOPIC_SCAN_STATUSES as readonly string[]).includes(v);

export interface TopicScanProposedLog {
  id: string;
  logDate: string;
  content: string;
  sourceLabel: string;
  sourceUrl: string;
  sourceContext: string;
}

export interface TopicScanMatchedTodo {
  todoId: string;
  title: string;
  category: string;
  dueDate: string;
  currentTopicId: string | null;
  currentTopicName: string;
  reason: string;
}

export interface TopicScanNewTodo {
  id: string;
  title: string;
  category: string;
  subTag: string;
  priority: RadarPriority;
  dueDate: string;
  prepare: string;
  askWho: string;
  sourceLabel: string;
  sourceUrl: string;
  sourceContext: string;
}

export interface TopicScanPreviewDto {
  cacheKey: string;
  engine: string;
  keywords: string[];
  feishuScannedCount: number;
  feishuChatCount: number;
  todosScannedCount: number;
  suggestedSummary: string;
  suggestedStatus: 'active' | 'blocked' | 'on_hold';
  suggestedLeadOwner: string;
  suggestedContacts: TopicContact[];
  proposedLogs: TopicScanProposedLog[];
  matchedTodos: TopicScanMatchedTodo[];
  newTodos: TopicScanNewTodo[];
  warnings: string[];
}

export interface StartTopicScanRequest {
  topicId?: string | null;
  name: string;
  category?: string;
  parentId?: string | null;
  parentName?: string;
  scanPrompt?: string;
  lookbackDays?: number;
  reuseCacheKey?: string;
  rerollCount?: number;
}

export interface TopicScanJobDto {
  requestId: string;
  status: TopicScanStatus;
  mode: 'full' | 'todos_only';
  topicId: string | null;
  name: string;
  category: string;
  parentId: string | null;
  parentName: string;
  scanPrompt: string;
  lookbackDays: number;
  reuseCacheKey: string;
  rerollCount: number;
  requestedAt: string;
  startedAt: string;
  finishedAt: string;
  message: string;
  result: TopicScanPreviewDto | null;
}

export interface ApplyTopicScanRequest {
  topicId?: string | null;
  name: string;
  category?: string;
  parentId?: string | null;
  applyMeta: boolean;
  status?: TopicStatus;
  summary?: string;
  leadOwner?: string;
  contacts?: TopicContact[];
  logs: Array<{
    logDate: string;
    content: string;
    sourceLabel?: string;
    sourceUrl?: string;
    sourceContext?: string;
  }>;
  linkTodoIds: string[];
  newTodos: Array<{
    title: string;
    category?: string;
    subTag?: string;
    priority?: RadarPriority;
    dueDate?: string;
    prepare?: string;
    askWho?: string;
    sourceLabel?: string;
    sourceUrl?: string;
    sourceContext?: string;
  }>;
}

export interface ApplyTopicScanResponse {
  topic: TopicDto;
  createdTopic: boolean;
  logsAdded: number;
  todosLinked: number;
  todosCreated: number;
}

export type AssistantChatRole = 'user' | 'assistant';

export interface AssistantChatMessage {
  role: AssistantChatRole;
  content: string;
}

export type AssistantOperationType =
  | 'create_item'
  | 'update_item'
  | 'create_topic'
  | 'update_topic'
  | 'add_topic_log';

export type AssistantAllowedTopicStatus = 'active' | 'blocked' | 'on_hold';

export interface AssistantOperation {
  opId: string;
  type: AssistantOperationType;
  summary: string;
  // create_item / update_item
  itemId?: string;
  section?: RadarSection;
  title?: string;
  category?: string;
  subTag?: string;
  priority?: RadarPriority;
  dueDate?: string;
  prepare?: string;
  askWho?: string;
  topicId?: string | null;
  topicRefName?: string;
  onHold?: boolean;
  done?: boolean;
  pinned?: boolean;
  sourceLabel?: string;
  sourceUrl?: string;
  sourceContext?: string;
  // create_topic / update_topic / add_topic_log
  topicTargetId?: string;
  name?: string;
  parentId?: string | null;
  parentRefName?: string;
  status?: AssistantAllowedTopicStatus;
  topicSummary?: string;
  leadOwner?: string;
  contacts?: TopicContact[];
  logDate?: string;
  content?: string;
}

export type AssistantFeishuAction =
  | {
      type: 'full_sync';
      reason: string;
    }
  | {
      type: 'search_feishu';
      queries: string[];
      personName?: string;
      chatName?: string;
      lookbackDays?: number;
      reason: string;
    };

export interface AssistantFeishuMessageBrief {
  chatName: string;
  sender: string;
  time: string;
  content: string;
  sourceUrl: string;
}

export interface AssistantFeishuDocBrief {
  title: string;
  url: string;
}

export interface AssistantFeishuSearchResultDto {
  queries: string[];
  personName: string;
  chatName: string;
  lookbackDays: number;
  messageCount: number;
  chatCount: number;
  messages: AssistantFeishuMessageBrief[];
  docs: AssistantFeishuDocBrief[];
  warnings: string[];
}

export interface AssistantFeishuSearchJobDto {
  requestId: string;
  status: TopicScanStatus;
  queries: string[];
  personName: string;
  chatName: string;
  lookbackDays: number;
  requestedAt: string;
  startedAt: string;
  finishedAt: string;
  message: string;
  result: AssistantFeishuSearchResultDto | null;
}

export interface StartAssistantFeishuSearchRequest {
  queries?: string[];
  personName?: string;
  chatName?: string;
  lookbackDays?: number;
}

export interface AssistantPlanRequest {
  message: string;
  history?: AssistantChatMessage[];
  feishuContext?: AssistantFeishuSearchResultDto | null;
}

export interface AssistantLocalPlanJobRef {
  requestId: string;
  status: 'pending' | 'running';
  message: string;
}

export interface AssistantPlanResponse {
  reply: string;
  engine: string;
  feishuAction: AssistantFeishuAction | null;
  operations: AssistantOperation[];
  warnings: string[];
  localPlanJob?: AssistantLocalPlanJobRef | null;
}

export interface AssistantPlanJobDto {
  requestId: string;
  status: TopicScanStatus;
  userMessage: string;
  history: AssistantChatMessage[];
  feishuContext: AssistantFeishuSearchResultDto | null;
  requestedAt: string;
  startedAt: string;
  finishedAt: string;
  message: string;
  result: AssistantPlanResponse | null;
}

export interface AssistantExecuteRequest {
  operations: AssistantOperation[];
}

export interface AssistantExecuteItemResult {
  opId: string;
  type: AssistantOperationType;
  ok: boolean;
  summary: string;
  error?: string;
  createdId?: string;
}

export interface AssistantExecuteResponse {
  appliedCount: number;
  failedCount: number;
  results: AssistantExecuteItemResult[];
}
