import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  ApplyTopicScanRequest,
  AssistantChatMessage,
  AssistantExecuteRequest,
  AssistantFeishuDocBrief,
  AssistantFeishuMessageBrief,
  AssistantFeishuSearchResultDto,
  AssistantOperation,
  AssistantPlanRequest,
  CreateCategoryRequest,
  CreateRadarItemRequest,
  CreateTopicLogRequest,
  CreateTopicRequest,
  FetchLlmModelsRequest,
  LLM_PROVIDERS,
  MergeTopicRequest,
  RADAR_PRIORITIES,
  RADAR_SECTIONS,
  RadarImageRef,
  RenameCategoryRequest,
  ReorderTopicRequest,
  RestoreCategoryRequest,
  RestoreRadarItemRequest,
  StartAssistantFeishuSearchRequest,
  StartTopicScanRequest,
  TOPIC_LOG_SOURCES,
  TOPIC_STATUSES,
  TestLlmConfigRequest,
  TopicContact,
  UpdateLlmConfigRequest,
  UpdateRadarItemRequest,
  UpdateTopicLogRequest,
  UpdateTopicRequest,
  UpsertLlmSiteRequest,
} from '@shared/api.interface';

export class RadarImageRefDto implements RadarImageRef {
  @IsString()
  @MaxLength(160)
  key!: string;

  @IsString()
  @MaxLength(300)
  path!: string;

  @IsString()
  @MaxLength(200)
  label!: string;

  @IsString()
  @MaxLength(80)
  sender!: string;

  @IsString()
  @MaxLength(64)
  time!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  messageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  downloadUrl?: string;
}

export class CreateRadarItemDto implements CreateRadarItemRequest {
  @IsString()
  @IsIn(RADAR_SECTIONS)
  section!: 'standup' | 'todo';

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  title!: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? undefined : value))
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? undefined : value))
  @IsString()
  @MaxLength(64)
  subTag?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? undefined : value))
  @IsString()
  @IsIn(RADAR_PRIORITIES)
  priority?: 'high' | 'medium' | 'low';

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? undefined : value))
  @IsString()
  @MaxLength(32)
  dueDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prepare?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  askWho?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  topicId?: string | null;
}

export class UpdateRadarItemDto implements UpdateRadarItemRequest {
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  done?: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  onHold?: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  subTag?: string;

  @IsOptional()
  @IsString()
  @IsIn(RADAR_PRIORITIES)
  priority?: 'high' | 'medium' | 'low';

  @IsOptional()
  @IsString()
  @MaxLength(32)
  dueDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prepare?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  askWho?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  topicId?: string | null;
}

export class RestoreRadarItemDto implements RestoreRadarItemRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  itemKey!: string;

  @IsString()
  @IsIn(RADAR_SECTIONS)
  section!: 'standup' | 'todo';

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  title!: string;

  @IsString()
  @MaxLength(64)
  category!: string;

  @IsString()
  @MaxLength(64)
  subTag!: string;

  @IsString()
  @IsIn(RADAR_PRIORITIES)
  priority!: 'high' | 'medium' | 'low';

  @IsString()
  @MaxLength(32)
  dueDate!: string;

  @IsString()
  @MaxLength(1000)
  prepare!: string;

  @IsString()
  @MaxLength(500)
  askWho!: string;

  @Type(() => Boolean)
  @IsBoolean()
  isSelfPromise!: boolean;

  @IsString()
  @MaxLength(160)
  sourceLabel!: string;

  @IsString()
  @MaxLength(1000)
  sourceUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  sourceContext?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => RadarImageRefDto)
  sourceImages?: RadarImageRefDto[];

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  topicId?: string | null;

  @Type(() => Boolean)
  @IsBoolean()
  done!: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  onHold?: boolean;

  @IsString()
  @MaxLength(16)
  createdDate!: string;
}

export class CreateCategoryDto implements CreateCategoryRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  name!: string;
}

export class RenameCategoryDto implements RenameCategoryRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  newName!: string;
}

export class RestoreCategoryDto implements RestoreCategoryRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  name!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  index!: number;

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  itemIds!: string[];
}

export class TopicContactDto implements TopicContact {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  role!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  name!: string;
}

export class CreateTopicDto implements CreateTopicRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @IsString()
  @IsIn(TOPIC_STATUSES)
  status?: 'active' | 'blocked' | 'on_hold' | 'done' | 'suggested';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  summary?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  owners?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  leadOwner?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => TopicContactDto)
  contacts?: TopicContactDto[];

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  parentId?: string | null;
}

export class UpdateTopicDto implements UpdateTopicRequest {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @IsString()
  @IsIn(TOPIC_STATUSES)
  status?: 'active' | 'blocked' | 'on_hold' | 'done' | 'suggested';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  summary?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  owners?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  leadOwner?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => TopicContactDto)
  contacts?: TopicContactDto[];

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '日期格式需为 YYYY-MM-DD' })
  lastActivityDate?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  parentId?: string | null;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  pinned?: boolean;
}

export class MergeTopicDto implements MergeTopicRequest {
  @IsUUID()
  targetTopicId!: string;
}

export class ReorderTopicDto implements ReorderTopicRequest {
  @IsUUID()
  topicId!: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  parentId?: string | null;

  @IsArray()
  @ArrayMaxSize(300)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  orderedIds!: string[];

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  pinned?: boolean;
}

export class CreateTopicLogDto implements CreateTopicLogRequest {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '日期格式需为 YYYY-MM-DD' })
  logDate?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;

  @IsOptional()
  @IsString()
  @IsIn(TOPIC_LOG_SOURCES)
  sourceType?: 'feishu' | 'manual' | 'todo_done';
}

export class UpdateTopicLogDto implements UpdateTopicLogRequest {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '日期格式需为 YYYY-MM-DD' })
  logDate?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content?: string;
}

export class UpsertLlmSiteDto implements UpsertLlmSiteRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(48)
  name!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(300)
  apiBase!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  model?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiKey?: string;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  clearApiKey?: boolean;
}

export class UpdateLlmConfigDto implements UpdateLlmConfigRequest {
  @IsOptional()
  @IsString()
  @IsIn(LLM_PROVIDERS)
  provider?: 'auto' | 'openai_compatible' | 'claude_cli' | 'rule';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiBase?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiKey?: string;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  clearApiKey?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  model?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(180)
  timeoutSec?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  activeSiteId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => UpsertLlmSiteDto)
  customSites?: UpsertLlmSiteDto[];
}

export class TestLlmConfigDto implements TestLlmConfigRequest {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiBase?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  siteId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  model?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(180)
  timeoutSec?: number;
}

export class FetchLlmModelsDto implements FetchLlmModelsRequest {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiBase?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  siteId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(180)
  timeoutSec?: number;
}

export class StartTopicScanDto implements StartTopicScanRequest {
  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  topicId?: string | null;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  parentId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  parentName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(600)
  scanPrompt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  lookbackDays?: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  reuseCacheKey?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  rerollCount?: number;
}

export class ApplyTopicScanLogDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '日期格式需为 YYYY-MM-DD' })
  logDate!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  sourceLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  sourceUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  sourceContext?: string;
}

export class ApplyTopicScanNewTodoDto {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  subTag?: string;

  @IsOptional()
  @IsString()
  @IsIn(RADAR_PRIORITIES)
  priority?: 'high' | 'medium' | 'low';

  @IsOptional()
  @IsString()
  @MaxLength(32)
  dueDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  prepare?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  askWho?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  sourceLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  sourceUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  sourceContext?: string;
}

export class ApplyTopicScanDto implements ApplyTopicScanRequest {
  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  topicId?: string | null;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  parentId?: string | null;

  @Type(() => Boolean)
  @IsBoolean()
  applyMeta!: boolean;

  @IsOptional()
  @IsString()
  @IsIn(TOPIC_STATUSES)
  status?: 'active' | 'blocked' | 'on_hold' | 'done' | 'suggested';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  summary?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  leadOwner?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => TopicContactDto)
  contacts?: TopicContactDto[];

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ApplyTopicScanLogDto)
  logs!: ApplyTopicScanLogDto[];

  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  linkTodoIds!: string[];

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ApplyTopicScanNewTodoDto)
  newTodos!: ApplyTopicScanNewTodoDto[];
}

const ASSISTANT_OPERATION_TYPES = [
  'create_item',
  'update_item',
  'create_topic',
  'update_topic',
  'add_topic_log',
] as const;

const ASSISTANT_ALLOWED_TOPIC_STATUSES = ['active', 'blocked', 'on_hold'] as const;

export class AssistantChatMessageDto implements AssistantChatMessage {
  @IsString()
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(4000)
  content!: string;
}

export class AssistantFeishuMessageBriefDto implements AssistantFeishuMessageBrief {
  @IsString()
  @MaxLength(160)
  chatName!: string;

  @IsString()
  @MaxLength(80)
  sender!: string;

  @IsString()
  @MaxLength(40)
  time!: string;

  @IsString()
  @MaxLength(600)
  content!: string;

  @IsString()
  @MaxLength(1000)
  sourceUrl!: string;
}

export class AssistantFeishuDocBriefDto implements AssistantFeishuDocBrief {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @MaxLength(1000)
  url!: string;
}

export class AssistantFeishuSearchResultInputDto implements AssistantFeishuSearchResultDto {
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  queries!: string[];

  @IsString()
  @MaxLength(100)
  personName!: string;

  @IsString()
  @MaxLength(160)
  chatName!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  lookbackDays!: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  messageCount!: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  chatCount!: number;

  @IsArray()
  @ArrayMaxSize(120)
  @ValidateNested({ each: true })
  @Type(() => AssistantFeishuMessageBriefDto)
  messages!: AssistantFeishuMessageBriefDto[];

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AssistantFeishuDocBriefDto)
  docs!: AssistantFeishuDocBriefDto[];

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  warnings!: string[];
}

export class StartAssistantFeishuSearchDto implements StartAssistantFeishuSearchRequest {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  queries?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(80)
  personName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  chatName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  lookbackDays?: number;
}

export class AssistantPlanDto implements AssistantPlanRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  message!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AssistantChatMessageDto)
  history?: AssistantChatMessageDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => AssistantFeishuSearchResultInputDto)
  feishuContext?: AssistantFeishuSearchResultInputDto | null;
}

export class AssistantOperationDto implements AssistantOperation {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  opId!: string;

  @IsString()
  @IsIn(ASSISTANT_OPERATION_TYPES)
  type!: 'create_item' | 'update_item' | 'create_topic' | 'update_topic' | 'add_topic_log';

  @IsString()
  @MinLength(1)
  @MaxLength(300)
  summary!: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? undefined : value))
  @ValidateIf((_, v: unknown) => v !== undefined && v !== null)
  @IsUUID()
  itemId?: string;

  @IsOptional()
  @IsString()
  @IsIn(RADAR_SECTIONS)
  section?: 'standup' | 'todo';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  subTag?: string;

  @IsOptional()
  @IsString()
  @IsIn(RADAR_PRIORITIES)
  priority?: 'high' | 'medium' | 'low';

  @IsOptional()
  @IsString()
  @MaxLength(32)
  dueDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  prepare?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  askWho?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  topicId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  topicRefName?: string;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  onHold?: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  done?: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  sourceLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  sourceUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  sourceContext?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? undefined : value))
  @ValidateIf((_, v: unknown) => v !== undefined && v !== null)
  @IsUUID()
  topicTargetId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) => (obj[key] === '' ? null : value))
  @ValidateIf((_, v: unknown) => v !== null && v !== undefined)
  @IsUUID()
  parentId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  parentRefName?: string;

  @IsOptional()
  @IsString()
  @IsIn(ASSISTANT_ALLOWED_TOPIC_STATUSES)
  status?: 'active' | 'blocked' | 'on_hold';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  topicSummary?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  leadOwner?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => TopicContactDto)
  contacts?: TopicContactDto[];

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '日期格式需为 YYYY-MM-DD' })
  logDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  content?: string;
}

export class AssistantExecuteDto implements AssistantExecuteRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => AssistantOperationDto)
  operations!: AssistantOperationDto[];
}
