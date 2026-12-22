import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@lark-apaas/fullstack-nestjs-core';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  ApplyTopicScanResponse,
  AssistantAllowedTopicStatus,
  AssistantChatMessage,
  AssistantExecuteItemResult,
  AssistantExecuteResponse,
  AssistantFeishuAction,
  AssistantFeishuDocBrief,
  AssistantFeishuMessageBrief,
  AssistantFeishuSearchJobDto,
  AssistantFeishuSearchResultDto,
  AssistantOperation,
  AssistantOperationType,
  AssistantPlanJobDto,
  AssistantPlanResponse,
  BoardResponse,
  CategoriesResponse,
  CoreGroupInfo,
  DeleteCategoryResponse,
  DeleteRadarItemResponse,
  DeleteTopicLogResponse,
  DeleteTopicResponse,
  FetchLlmModelsResponse,
  LlmConfigDto,
  LlmProvider,
  LlmSiteDto,
  RadarImageRef,
  RadarItemDto,
  RadarMetaDto,
  ReorderTopicResponse,
  SyncStatusDto,
  TestLlmConfigResponse,
  TopicContact,
  TopicDto,
  TopicLogDto,
  TopicScanJobDto,
  TopicScanMatchedTodo,
  TopicScanNewTodo,
  TopicScanPreviewDto,
  TopicScanProposedLog,
  TopicStatus,
  isLlmProvider,
  isRadarPriority,
  isRadarSection,
  isSyncRequestStatus,
  isTopicLogSource,
  isTopicScanStatus,
  isTopicStatus,
} from '@shared/api.interface';
import { radarItem, radarMeta, radarTopic, radarTopicLog } from '@server/database/schema';
import {
  ApplyTopicScanDto,
  AssistantExecuteDto,
  AssistantOperationDto,
  AssistantPlanDto,
  CreateRadarItemDto,
  CreateTopicDto,
  CreateTopicLogDto,
  FetchLlmModelsDto,
  ReorderTopicDto,
  RestoreCategoryDto,
  RestoreRadarItemDto,
  StartAssistantFeishuSearchDto,
  StartTopicScanDto,
  TestLlmConfigDto,
  UpdateLlmConfigDto,
  UpdateRadarItemDto,
  UpdateTopicDto,
  UpdateTopicLogDto,
} from './radar.dto';

const DEFAULT_CATEGORIES: readonly string[] = [
  '版本迭代',
  '2027规划',
  '马甲包与审核',
  '数据复盘',
  '日常协作',
];

const CATEGORIES_META_KEY = 'categories';
const SYNC_REQUEST_META_KEY = 'sync_request';
const TOPIC_SCAN_META_KEY = 'topic_scan_request';
const ASSISTANT_FEISHU_META_KEY = 'assistant_feishu_search';
const ASSISTANT_PLAN_JOB_META_KEY = 'assistant_plan_job';
const LLM_CONFIG_META_KEY = 'llm_config';
const PINNED_META_KEY = 'pinned_ids';
const TOPIC_PARENTS_META_KEY = 'topic_parents';
const TOPIC_ORDER_META_KEY = 'topic_order';
const ROOT_ORDER_KEY = '__root__';
const SYNC_RUNNING_STALE_MS = 4 * 60 * 1000;
const SYNC_PENDING_STALE_MS = 60 * 1000;
const ASSISTANT_PLAN_PENDING_STALE_MS = 45 * 1000;

const TOPIC_STATUS_SORT_WEIGHT: Record<TopicStatus, number> = {
  blocked: 0,
  active: 1,
  on_hold: 2,
  suggested: 3,
  done: 4,
};

type RadarItemRow = typeof radarItem.$inferSelect;
type RadarMetaRow = typeof radarMeta.$inferSelect;
type RadarTopicRow = typeof radarTopic.$inferSelect;
type RadarTopicLogRow = typeof radarTopicLog.$inferSelect;

@Injectable()
export class RadarService {
  private readonly logger = new Logger(RadarService.name);

  constructor(@Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase) {}

  private getTodayCnDate(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  }

  private toTopicLogDto(row: RadarTopicLogRow): TopicLogDto {
    const sourceType = isTopicLogSource(row.sourceType) ? row.sourceType : 'manual';
    return {
      id: row.id,
      logKey: row.logKey,
      topicId: row.topicId,
      logDate: row.logDate,
      content: row.content,
      sourceType,
      sourceLabel: row.sourceLabel ?? '',
      sourceUrl: row.sourceUrl ?? '',
      sourceContext: row.sourceContext ?? '',
      sourceImages: this.parseSourceImages(row.sourceImages),
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    };
  }

  private sanitizeTopicContacts(list: TopicContact[] | undefined): TopicContact[] {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const result: TopicContact[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const role: string = typeof item.role === 'string' ? item.role.trim() : '';
      const name: string = typeof item.name === 'string' ? item.name.trim() : '';
      if (!role || !name) continue;
      const key = `${role}|${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ role: role.slice(0, 32), name: name.slice(0, 64) });
      if (result.length >= 30) break;
    }
    return result;
  }

  private parseTopicContacts(rawJson: string | null | undefined): TopicContact[] {
    if (!rawJson) return [];
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (!Array.isArray(parsed)) return [];
      return this.sanitizeTopicContacts(parsed as TopicContact[]);
    } catch {
      return [];
    }
  }

  private toTopicDto(
    row: RadarTopicRow,
    logs: TopicLogDto[],
    pinned: boolean = false,
    parentId: string | null = null,
  ): TopicDto {
    const status: TopicStatus = isTopicStatus(row.status) ? row.status : 'active';
    return {
      id: row.id,
      topicKey: row.topicKey,
      name: row.name,
      category: row.category,
      status,
      summary: row.summary ?? '',
      owners: row.owners ?? '',
      leadOwner: row.leadOwner ?? '',
      contacts: this.parseTopicContacts(row.contactsJson),
      lastActivityDate: row.lastActivityDate ?? '',
      parentId: parentId || null,
      pinned: Boolean(pinned),
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
      logs,
    };
  }

  private toItemDto(row: RadarItemRow, pinned: boolean = false): RadarItemDto {
    const section = isRadarSection(row.section) ? row.section : 'todo';
    const priority = isRadarPriority(row.priority) ? row.priority : 'medium';
    return {
      id: row.id,
      itemKey: row.itemKey,
      section,
      title: row.title,
      category: row.category,
      subTag: row.subTag,
      priority,
      dueDate: row.dueDate,
      prepare: row.prepare,
      askWho: row.askWho,
      isSelfPromise: row.isSelfPromise,
      sourceLabel: row.sourceLabel,
      sourceUrl: row.sourceUrl,
      sourceContext: row.sourceContext ?? '',
      sourceImages: this.parseSourceImages(row.sourceImages),
      topicId: row.topicId ?? null,
      done: row.done,
      onHold: Boolean(row.onHold),
      pinned: Boolean(pinned),
      createdDate: row.createdDate,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    };
  }

  private parseSourceImages(rawJson: string | null | undefined): RadarImageRef[] {
    try {
      const parsed: unknown = JSON.parse(rawJson || '[]');
      if (!Array.isArray(parsed)) return [];
      const result: RadarImageRef[] = [];
      for (const item of parsed) {
        if (typeof item !== 'object' || item === null) continue;
        const obj = item as {
          key?: unknown;
          path?: unknown;
          label?: unknown;
          sender?: unknown;
          time?: unknown;
          messageUrl?: unknown;
          downloadUrl?: unknown;
        };
        const path: string = typeof obj.path === 'string' ? obj.path.trim() : '';
        const downloadUrl: string =
          typeof obj.downloadUrl === 'string' ? obj.downloadUrl.trim() : '';
        if (!path && !downloadUrl) continue;
        result.push({
          key: typeof obj.key === 'string' ? obj.key : '',
          path,
          label: typeof obj.label === 'string' ? obj.label : '图片',
          sender: typeof obj.sender === 'string' ? obj.sender : '',
          time: typeof obj.time === 'string' ? obj.time : '',
          messageUrl: typeof obj.messageUrl === 'string' ? obj.messageUrl : undefined,
          downloadUrl: downloadUrl || undefined,
        });
      }
      return result;
    } catch {
      return [];
    }
  }

  private parseCoreGroups(rawJson: string): CoreGroupInfo[] {
    try {
      const parsed: unknown = JSON.parse(rawJson || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((x: unknown): x is { name?: unknown; reason?: unknown } => typeof x === 'object' && x !== null)
        .map((x: { name?: unknown; reason?: unknown }) => ({
          name: String(x.name ?? ''),
          reason: String(x.reason ?? ''),
        }))
        .filter((x: CoreGroupInfo) => x.name.length > 0);
    } catch {
      return [];
    }
  }

  private parseCategoryList(rawJson: string): string[] {
    try {
      const parsed: unknown = JSON.parse(rawJson || '[]');
      if (!Array.isArray(parsed)) return [];
      const unique: string[] = [];
      for (const item of parsed) {
        if (typeof item === 'string') {
          const clean = item.trim();
          if (clean && !unique.includes(clean)) {
            unique.push(clean);
          }
        }
      }
      return unique;
    } catch {
      return [];
    }
  }

  private async getStoredCategories(): Promise<string[]> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, CATEGORIES_META_KEY))
      .limit(1);

    if (rows[0]) {
      const list = this.parseCategoryList(rows[0].coreGroupsJson);
      if (list.length > 0) return list;
    }

    const initial: string[] = [...DEFAULT_CATEGORIES];
    await this.saveStoredCategories(initial);
    return initial;
  }

  private async saveStoredCategories(categories: string[]): Promise<string[]> {
    const cleanList: string[] = [];
    for (const c of categories) {
      const trimmed: string = c.trim();
      if (trimmed && !cleanList.includes(trimmed)) {
        cleanList.push(trimmed);
      }
    }
    const serialized: string = JSON.stringify(cleanList);
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: CATEGORIES_META_KEY,
        lastRunDisplay: '',
        windowLabel: '',
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });
    return cleanList;
  }

  private async getPinnedStore(): Promise<{ itemIds: string[]; topicIds: string[] }> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, PINNED_META_KEY))
      .limit(1);

    const row = rows[0];
    if (!row) return { itemIds: [], topicIds: [] };
    try {
      const parsed: unknown = JSON.parse(row.coreGroupsJson || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { itemIds: [], topicIds: [] };
      }
      const obj = parsed as { itemIds?: unknown; topicIds?: unknown };
      const sanitizeIds = (raw: unknown): string[] => {
        if (!Array.isArray(raw)) return [];
        const seen = new Set<string>();
        const res: string[] = [];
        for (const v of raw) {
          if (typeof v === 'string') {
            const clean = v.trim();
            if (clean && !seen.has(clean)) {
              seen.add(clean);
              res.push(clean);
            }
          }
        }
        return res;
      };
      return {
        itemIds: sanitizeIds(obj.itemIds),
        topicIds: sanitizeIds(obj.topicIds),
      };
    } catch {
      return { itemIds: [], topicIds: [] };
    }
  }

  private async savePinnedStore(store: { itemIds: string[]; topicIds: string[] }): Promise<void> {
    const serialized = JSON.stringify({
      itemIds: store.itemIds.slice(0, 500),
      topicIds: store.topicIds.slice(0, 200),
    });
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: PINNED_META_KEY,
        lastRunDisplay: '',
        windowLabel: '',
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });
  }

  private async setPinnedId(
    kind: 'item' | 'topic',
    id: string,
    pinned: boolean,
  ): Promise<boolean> {
    const store = await this.getPinnedStore();
    const list = kind === 'item' ? store.itemIds : store.topicIds;
    const filtered = list.filter((x: string) => x !== id);
    const nextList = pinned ? [id, ...filtered] : filtered;
    if (kind === 'item') {
      store.itemIds = nextList;
    } else {
      store.topicIds = nextList;
    }
    await this.savePinnedStore(store);
    return pinned;
  }

  private async getTopicParentsStore(): Promise<Record<string, string>> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, TOPIC_PARENTS_META_KEY))
      .limit(1);

    const row = rows[0];
    if (!row) return {};
    try {
      const parsed: unknown = JSON.parse(row.coreGroupsJson || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof k === 'string' && typeof v === 'string') {
          const ck = k.trim();
          const cv = v.trim();
          if (ck && cv && ck !== cv) {
            clean[ck] = cv;
          }
        }
      }
      return clean;
    } catch {
      return {};
    }
  }

  private async saveTopicParentsStore(store: Record<string, string>): Promise<void> {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(store)) {
      const ck = k.trim();
      const cv = v.trim();
      if (ck && cv && ck !== cv) {
        clean[ck] = cv;
      }
    }
    const serialized = JSON.stringify(clean);
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: TOPIC_PARENTS_META_KEY,
        lastRunDisplay: '',
        windowLabel: '',
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });
  }

  private async getTopicOrderStore(): Promise<Record<string, string[]>> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, TOPIC_ORDER_META_KEY))
      .limit(1);

    const row = rows[0];
    if (!row) return {};
    try {
      const parsed: unknown = JSON.parse(row.coreGroupsJson || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const clean: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        const ck = k.trim();
        if (!ck || !Array.isArray(v)) continue;
        const ids = Array.from(
          new Set(
            v
              .filter((item): item is string => typeof item === 'string')
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        );
        if (ids.length > 0) {
          clean[ck] = ids;
        }
      }
      return clean;
    } catch {
      return {};
    }
  }

  private async saveTopicOrderStore(store: Record<string, string[]>): Promise<void> {
    const clean: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(store)) {
      const ck = k.trim();
      if (!ck || !Array.isArray(v)) continue;
      const ids = Array.from(new Set(v.map((item) => item.trim()).filter(Boolean)));
      if (ids.length > 0) {
        clean[ck] = ids;
      }
    }
    const serialized = JSON.stringify(clean);
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: TOPIC_ORDER_META_KEY,
        lastRunDisplay: '',
        windowLabel: '',
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });
  }

  private compareTopicRows(
    a: { id: string; status: TopicStatus; lastActivityDate: string; createdAt: Date; pinned: boolean; parentId: string | null },
    b: { id: string; status: TopicStatus; lastActivityDate: string; createdAt: Date; pinned: boolean; parentId: string | null },
    orderIndexByBucket: Map<string, Map<string, number>>,
    pinnedTopicIndex: Map<string, number>,
  ): number {
    const bucketA = a.parentId ?? ROOT_ORDER_KEY;
    const bucketB = b.parentId ?? ROOT_ORDER_KEY;
    if (bucketA !== bucketB) {
      if (bucketA === ROOT_ORDER_KEY) return -1;
      if (bucketB === ROOT_ORDER_KEY) return 1;
      return bucketA.localeCompare(bucketB);
    }
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const bucketMap = orderIndexByBucket.get(bucketA);
    if (bucketMap) {
      const idxA = bucketMap.get(a.id);
      const idxB = bucketMap.get(b.id);
      if (idxA !== undefined && idxB !== undefined && idxA !== idxB) {
        return idxA - idxB;
      }
      if (idxA !== undefined && idxB === undefined) return -1;
      if (idxA === undefined && idxB !== undefined) return 1;
    }
    if (a.pinned && b.pinned) {
      return (pinnedTopicIndex.get(a.id) ?? 0) - (pinnedTopicIndex.get(b.id) ?? 0);
    }
    const wa: number = TOPIC_STATUS_SORT_WEIGHT[a.status];
    const wb: number = TOPIC_STATUS_SORT_WEIGHT[b.status];
    if (wa !== wb) return wa - wb;
    if (a.lastActivityDate !== b.lastActivityDate) {
      return b.lastActivityDate.localeCompare(a.lastActivityDate);
    }
    const createdA = a.createdAt instanceof Date ? a.createdAt.toISOString() : String(a.createdAt);
    const createdB = b.createdAt instanceof Date ? b.createdAt.toISOString() : String(b.createdAt);
    if (createdA !== createdB) {
      return createdB.localeCompare(createdA);
    }
    return a.id.localeCompare(b.id);
  }

  private resolveTopicParentMap(
    topicRows: RadarTopicRow[],
    rawParents: Record<string, string>,
  ): Map<string, string> {
    const formalRows = topicRows.filter((tr: RadarTopicRow) => tr.status !== 'suggested');
    const formalIds = new Set<string>(formalRows.map((tr: RadarTopicRow) => tr.id));
    const resolved = new Map<string, string>();
    for (const tr of formalRows) {
      const pid = rawParents[tr.id];
      if (!pid || pid === tr.id || !formalIds.has(pid)) continue;
      // Enforce 2-level hierarchy: parent itself cannot be a child of another topic
      if (rawParents[pid] && formalIds.has(rawParents[pid])) continue;
      resolved.set(tr.id, pid);
    }
    return resolved;
  }

  private async validateParentIdForTopic(
    topicId: string | null,
    rawParentId: string | null,
    topicParents: Record<string, string>,
  ): Promise<string | null> {
    const cleanParentId = typeof rawParentId === 'string' ? rawParentId.trim() : '';
    if (!cleanParentId) return null;

    if (topicId && cleanParentId === topicId) {
      throw new BadRequestException('不能将事项设为自己的子需求');
    }

    const parentRows: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .where(eq(radarTopic.id, cleanParentId))
      .limit(1);
    if (!parentRows[0] || parentRows[0].status === 'suggested') {
      throw new BadRequestException('所选父事项不存在或尚未确认');
    }

    const grandParentId = topicParents[cleanParentId];
    if (grandParentId && grandParentId !== cleanParentId) {
      const grandParentRows: RadarTopicRow[] = await this.db
        .select()
        .from(radarTopic)
        .where(eq(radarTopic.id, grandParentId))
        .limit(1);
      if (grandParentRows[0] && grandParentRows[0].status !== 'suggested') {
        throw new BadRequestException('目前仅支持两级目录，不能选择子需求作为父事项');
      }
    }

    if (topicId) {
      const childIds = Object.entries(topicParents)
        .filter(([cid, pid]) => pid === topicId && cid !== topicId)
        .map(([cid]) => cid);
      if (childIds.length > 0) {
        const existingTopics = await this.db.select({ id: radarTopic.id }).from(radarTopic);
        const existingIds = new Set(existingTopics.map((r) => r.id));
        if (childIds.some((cid) => existingIds.has(cid))) {
          throw new BadRequestException('该事项下已有子需求，请先移出子需求后再归入其他父事项');
        }
      }
    }

    return cleanParentId;
  }

  async getBoard(): Promise<BoardResponse> {
    const metaRows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, 'latest'))
      .limit(1);

    const metaRow: RadarMetaRow | undefined = metaRows[0];
    const meta: RadarMetaDto = metaRow
      ? {
          lastRunDisplay: metaRow.lastRunDisplay,
          windowLabel: metaRow.windowLabel,
          coreGroups: this.parseCoreGroups(metaRow.coreGroupsJson),
        }
      : {
          lastRunDisplay: '',
          windowLabel: '',
          coreGroups: [],
        };

    const storedCategories: string[] = await this.getStoredCategories();
    const pinnedStore = await this.getPinnedStore();
    const pinnedItemIndex = new Map<string, number>(
      pinnedStore.itemIds.map((id: string, idx: number) => [id, idx]),
    );
    const pinnedTopicIndex = new Map<string, number>(
      pinnedStore.topicIds.map((id: string, idx: number) => [id, idx]),
    );

    const rows: RadarItemRow[] = await this.db
      .select()
      .from(radarItem)
      .orderBy(asc(radarItem.done), desc(radarItem.createdAt), asc(radarItem.id))
      .limit(500);

    const standup: RadarItemDto[] = [];
    const todos: RadarItemDto[] = [];
    const categorySet = new Set<string>(storedCategories);

    for (const row of rows) {
      const dto: RadarItemDto = this.toItemDto(row, pinnedItemIndex.has(row.id));
      if (dto.section === 'standup') {
        standup.push(dto);
      } else {
        todos.push(dto);
        if (!dto.done && dto.category) {
          categorySet.add(dto.category);
        }
      }
    }

    const sortRadarItems = (a: RadarItemDto, b: RadarItemDto): number => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) {
        return (pinnedItemIndex.get(a.id) ?? 0) - (pinnedItemIndex.get(b.id) ?? 0);
      }
      if (a.createdAt !== b.createdAt) {
        return b.createdAt.localeCompare(a.createdAt);
      }
      return a.id.localeCompare(b.id);
    };
    standup.sort(sortRadarItems);
    todos.sort(sortRadarItems);

    const categories: string[] = Array.from(categorySet);
    if (categories.length !== storedCategories.length) {
      await this.saveStoredCategories(categories);
    }

    const topicRows: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .orderBy(desc(radarTopic.lastActivityDate), desc(radarTopic.createdAt), asc(radarTopic.id))
      .limit(200);

    const rawTopicParents = await this.getTopicParentsStore();
    const resolvedTopicParents = this.resolveTopicParentMap(topicRows, rawTopicParents);
    const rawTopicOrder = await this.getTopicOrderStore();
    const orderIndexByBucket = new Map<string, Map<string, number>>();
    for (const [bucketKey, ids] of Object.entries(rawTopicOrder)) {
      orderIndexByBucket.set(
        bucketKey,
        new Map<string, number>(ids.map((id: string, idx: number) => [id, idx])),
      );
    }

    const logRows: RadarTopicLogRow[] = await this.db
      .select()
      .from(radarTopicLog)
      .orderBy(desc(radarTopicLog.logDate), desc(radarTopicLog.createdAt))
      .limit(1000);

    const logsByTopic = new Map<string, TopicLogDto[]>();
    for (const lr of logRows) {
      const list = logsByTopic.get(lr.topicId) ?? [];
      list.push(this.toTopicLogDto(lr));
      logsByTopic.set(lr.topicId, list);
    }

    const topics: TopicDto[] = topicRows
      .map((tr: RadarTopicRow) =>
        this.toTopicDto(
          tr,
          logsByTopic.get(tr.id) ?? [],
          pinnedTopicIndex.has(tr.id),
          resolvedTopicParents.get(tr.id) ?? null,
        ),
      )
      .sort((a: TopicDto, b: TopicDto) =>
        this.compareTopicRows(
          {
            id: a.id,
            status: a.status,
            lastActivityDate: a.lastActivityDate,
            createdAt: new Date(a.createdAt),
            pinned: a.pinned,
            parentId: a.parentId,
          },
          {
            id: b.id,
            status: b.status,
            lastActivityDate: b.lastActivityDate,
            createdAt: new Date(b.createdAt),
            pinned: b.pinned,
            parentId: b.parentId,
          },
          orderIndexByBucket,
          pinnedTopicIndex,
        ),
      );

    return {
      meta,
      standup,
      todos,
      categories,
      topics,
    };
  }

  async createItem(dto: CreateRadarItemDto): Promise<RadarItemDto> {
    const now: Date = new Date();
    const todayStr: string = this.getTodayCnDate();
    const randSuffix: string = Math.random().toString(36).slice(2, 8);
    const itemKey: string = `manual_${now.getTime()}_${randSuffix}`;

    const defaultCategory: string = dto.section === 'standup' ? '个人备忘' : '日常协作';
    const defaultSubTag: string = dto.section === 'standup' ? '早会' : '常规';
    const finalCat: string = (dto.category ?? defaultCategory).trim();

    if (dto.section === 'todo' && finalCat) {
      const existingCats: string[] = await this.getStoredCategories();
      if (!existingCats.includes(finalCat)) {
        await this.saveStoredCategories([...existingCats, finalCat]);
      }
    }

    const inserted: RadarItemRow[] = await this.db
      .insert(radarItem)
      .values({
        itemKey,
        section: dto.section,
        title: dto.title.trim(),
        category: finalCat,
        subTag: (dto.subTag ?? defaultSubTag).trim(),
        priority: dto.priority ?? 'medium',
        dueDate: (dto.dueDate ?? '待定').trim(),
        prepare: (dto.prepare ?? '').trim(),
        askWho: (dto.askWho ?? '').trim(),
        isSelfPromise: false,
        sourceLabel: '网页端手动添加',
        sourceUrl: '',
        sourceContext: '',
        sourceImages: '[]',
        topicId: dto.topicId ?? null,
        done: false,
        onHold: false,
        createdDate: todayStr,
      })
      .returning();

    this.logger.log(`Created radar item ${inserted[0].id} in section ${dto.section}`);
    return this.toItemDto(inserted[0]);
  }

  async updateItem(id: string, dto: UpdateRadarItemDto): Promise<RadarItemDto> {
    const existing: RadarItemRow[] = await this.db
      .select()
      .from(radarItem)
      .where(eq(radarItem.id, id))
      .limit(1);

    if (!existing[0]) {
      throw new NotFoundException('待办条目不存在');
    }

    const nextCategory: string =
      typeof dto.category === 'string' ? dto.category.trim() : existing[0].category;
    if (existing[0].section === 'todo' && nextCategory) {
      const cats: string[] = await this.getStoredCategories();
      if (!cats.includes(nextCategory)) {
        await this.saveStoredCategories([...cats, nextCategory]);
      }
    }

    let nextDone: boolean = typeof dto.done === 'boolean' ? dto.done : existing[0].done;
    let nextOnHold: boolean =
      typeof dto.onHold === 'boolean' ? dto.onHold : Boolean(existing[0].onHold);
    if (dto.done === true) {
      nextOnHold = false;
    } else if (dto.onHold === true && typeof dto.done !== 'boolean') {
      nextDone = false;
    }

    const nextTitle: string =
      typeof dto.title === 'string' ? dto.title.trim() : existing[0].title;
    const nextTopicId: string | null =
      dto.topicId !== undefined ? dto.topicId : (existing[0].topicId ?? null);

    const updated: RadarItemRow[] = await this.db
      .update(radarItem)
      .set({
        done: nextDone,
        onHold: nextOnHold,
        title: nextTitle,
        category: nextCategory,
        subTag: typeof dto.subTag === 'string' ? dto.subTag.trim() : existing[0].subTag,
        priority: typeof dto.priority === 'string' ? dto.priority : existing[0].priority,
        dueDate: typeof dto.dueDate === 'string' ? dto.dueDate.trim() : existing[0].dueDate,
        prepare: typeof dto.prepare === 'string' ? dto.prepare.trim() : existing[0].prepare,
        askWho: typeof dto.askWho === 'string' ? dto.askWho.trim() : existing[0].askWho,
        topicId: nextTopicId,
        updatedAt: new Date(),
      })
      .where(eq(radarItem.id, id))
      .returning();

    if (!existing[0].done && nextDone && nextTopicId) {
      const todayStr: string = this.getTodayCnDate();
      const logKey = `tl_done_${existing[0].id}_${todayStr}`;
      await this.db
        .insert(radarTopicLog)
        .values({
          logKey,
          topicId: nextTopicId,
          logDate: todayStr,
          content: `已完成待办：${nextTitle}`,
          sourceType: 'todo_done',
          sourceLabel: '待办勾选完成',
          sourceUrl: existing[0].sourceUrl ?? '',
          sourceContext: '',
          sourceImages: '[]',
        })
        .onConflictDoNothing({ target: radarTopicLog.logKey });

      await this.bumpTopicActivityDate(nextTopicId, todayStr);
    }

    let isPinned = false;
    if (typeof dto.pinned === 'boolean') {
      isPinned = await this.setPinnedId('item', id, dto.pinned);
    } else if (nextDone) {
      isPinned = await this.setPinnedId('item', id, false);
    } else {
      const store = await this.getPinnedStore();
      isPinned = store.itemIds.includes(id);
    }

    return this.toItemDto(updated[0], isPinned);
  }

  async deleteItem(id: string): Promise<DeleteRadarItemResponse> {
    const deleted: RadarItemRow[] = await this.db
      .delete(radarItem)
      .where(eq(radarItem.id, id))
      .returning();

    if (!deleted[0]) {
      throw new NotFoundException('待办条目不存在');
    }

    await this.setPinnedId('item', id, false);
    this.logger.log(`Deleted radar item ${id}`);
    return { ok: true, id };
  }

  async restoreItem(dto: RestoreRadarItemDto): Promise<RadarItemDto> {
    const existing: RadarItemRow[] = await this.db
      .select()
      .from(radarItem)
      .where(eq(radarItem.itemKey, dto.itemKey))
      .limit(1);

    const safeKey: string = existing[0]
      ? `${dto.itemKey}_r_${Date.now().toString(36)}`
      : dto.itemKey;

    const inserted: RadarItemRow[] = await this.db
      .insert(radarItem)
      .values({
        itemKey: safeKey,
        section: dto.section,
        title: dto.title.trim(),
        category: dto.category.trim(),
        subTag: dto.subTag.trim(),
        priority: dto.priority,
        dueDate: dto.dueDate.trim(),
        prepare: dto.prepare,
        askWho: dto.askWho,
        isSelfPromise: dto.isSelfPromise,
        sourceLabel: dto.sourceLabel,
        sourceUrl: dto.sourceUrl,
        sourceContext: dto.sourceContext ?? '',
        sourceImages: JSON.stringify(dto.sourceImages ?? []),
        topicId: dto.topicId ?? null,
        done: dto.done,
        onHold: Boolean(dto.onHold),
        createdDate: dto.createdDate,
      })
      .returning();

    return this.toItemDto(inserted[0]);
  }

  async createCategory(name: string): Promise<CategoriesResponse> {
    const clean: string = name.trim();
    if (!clean) {
      throw new BadRequestException('分组名称不能为空');
    }
    const existing: string[] = await this.getStoredCategories();
    if (!existing.includes(clean)) {
      const saved: string[] = await this.saveStoredCategories([...existing, clean]);
      return { categories: saved };
    }
    return { categories: existing };
  }

  async renameCategory(oldName: string, newName: string): Promise<CategoriesResponse> {
    const cleanOld: string = oldName.trim();
    const cleanNew: string = newName.trim();
    if (!cleanOld || !cleanNew) {
      throw new BadRequestException('分组名称不能为空');
    }

    const existing: string[] = await this.getStoredCategories();
    if (!existing.includes(cleanOld)) {
      throw new NotFoundException('原分组不存在');
    }

    const nextList: string[] = [];
    for (const c of existing) {
      const target: string = c === cleanOld ? cleanNew : c;
      if (!nextList.includes(target)) {
        nextList.push(target);
      }
    }

    await this.db
      .update(radarItem)
      .set({ category: cleanNew, updatedAt: new Date() })
      .where(and(eq(radarItem.section, 'todo'), eq(radarItem.category, cleanOld)));

    const saved: string[] = await this.saveStoredCategories(nextList);
    return { categories: saved };
  }

  async deleteCategory(name: string): Promise<DeleteCategoryResponse> {
    const clean: string = name.trim();
    const existing: string[] = await this.getStoredCategories();
    const idx: number = existing.indexOf(clean);
    if (idx === -1) {
      throw new NotFoundException('分组不存在');
    }
    if (existing.length <= 1) {
      throw new BadRequestException('至少保留一个分组');
    }

    const remaining: string[] = existing.filter((c: string) => c !== clean);
    const fallbackCategory: string = remaining.includes('日常协作')
      ? '日常协作'
      : remaining[0];

    const affected: Array<{ id: string }> = await this.db
      .select({ id: radarItem.id })
      .from(radarItem)
      .where(and(eq(radarItem.section, 'todo'), eq(radarItem.category, clean)));

    const movedItemIds: string[] = affected.map((r: { id: string }) => r.id);

    if (movedItemIds.length > 0) {
      await this.db
        .update(radarItem)
        .set({ category: fallbackCategory, updatedAt: new Date() })
        .where(and(eq(radarItem.section, 'todo'), eq(radarItem.category, clean)));
    }

    const saved: string[] = await this.saveStoredCategories(remaining);
    return {
      categories: saved,
      fallbackCategory,
      movedItemIds,
      removedName: clean,
      removedIndex: idx,
    };
  }

  async restoreCategory(dto: RestoreCategoryDto): Promise<CategoriesResponse> {
    const clean: string = dto.name.trim();
    if (!clean) {
      throw new BadRequestException('分组名称不能为空');
    }
    const existing: string[] = await this.getStoredCategories();
    const nextList: string[] = existing.filter((c: string) => c !== clean);
    const insertIdx: number = Math.min(Math.max(0, dto.index), nextList.length);
    nextList.splice(insertIdx, 0, clean);

    if (dto.itemIds.length > 0) {
      const uuidChunks = dto.itemIds.map((id: string) => sql`${id}::uuid`);
      const idListSql = sql.join(uuidChunks, sql`, `);
      await this.db
        .update(radarItem)
        .set({ category: clean, updatedAt: new Date() })
        .where(sql`${radarItem.id} IN (${idListSql})`);
    }

    const saved: string[] = await this.saveStoredCategories(nextList);
    return { categories: saved };
  }

  private parseSyncStatus(rawJson: string | null | undefined): SyncStatusDto {
    const empty: SyncStatusDto = {
      requestId: '',
      status: 'idle',
      requestedAt: '',
      startedAt: '',
      finishedAt: '',
      message: '',
    };
    if (!rawJson) return empty;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (typeof parsed !== 'object' || parsed === null) return empty;
      const obj = parsed as {
        requestId?: unknown;
        status?: unknown;
        requestedAt?: unknown;
        startedAt?: unknown;
        finishedAt?: unknown;
        message?: unknown;
      };
      const rawStatus: string = typeof obj.status === 'string' ? obj.status : 'idle';
      return {
        requestId: typeof obj.requestId === 'string' ? obj.requestId : '',
        status: isSyncRequestStatus(rawStatus) ? rawStatus : 'idle',
        requestedAt: typeof obj.requestedAt === 'string' ? obj.requestedAt : '',
        startedAt: typeof obj.startedAt === 'string' ? obj.startedAt : '',
        finishedAt: typeof obj.finishedAt === 'string' ? obj.finishedAt : '',
        message: typeof obj.message === 'string' ? obj.message : '',
      };
    } catch {
      return empty;
    }
  }

  async getSyncStatus(): Promise<SyncStatusDto> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, SYNC_REQUEST_META_KEY))
      .limit(1);

    if (!rows[0]) {
      return this.parseSyncStatus('');
    }
    return this.parseSyncStatus(rows[0].coreGroupsJson);
  }

  async triggerSync(): Promise<SyncStatusDto> {
    const current: SyncStatusDto = await this.getSyncStatus();
    const nowMs: number = Date.now();

    if (current.status === 'running' && current.startedAt) {
      const startedMs: number = new Date(current.startedAt).getTime();
      if (!Number.isNaN(startedMs) && nowMs - startedMs < SYNC_RUNNING_STALE_MS) {
        return current;
      }
    }

    if (current.status === 'pending' && current.requestedAt) {
      const reqMs: number = new Date(current.requestedAt).getTime();
      if (!Number.isNaN(reqMs) && nowMs - reqMs < SYNC_PENDING_STALE_MS) {
        return current;
      }
    }

    const nextDto: SyncStatusDto = {
      requestId: `sync_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      status: 'pending',
      requestedAt: new Date(nowMs).toISOString(),
      startedAt: '',
      finishedAt: '',
      message: '已向电脑发送同步请求，等待响应...',
    };
    const serialized: string = JSON.stringify(nextDto);

    await this.db
      .insert(radarMeta)
      .values({
        metaKey: SYNC_REQUEST_META_KEY,
        lastRunDisplay: nextDto.requestedAt,
        windowLabel: nextDto.status,
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          lastRunDisplay: nextDto.requestedAt,
          windowLabel: nextDto.status,
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });

    this.logger.log(`Queued remote Feishu sync request ${nextDto.requestId}`);
    return nextDto;
  }

  private async bumpTopicActivityDate(topicId: string, activityDate: string): Promise<void> {
    if (!activityDate) return;
    const rows: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .where(eq(radarTopic.id, topicId))
      .limit(1);
    if (!rows[0]) return;
    const nextDate: string =
      !rows[0].lastActivityDate || activityDate > rows[0].lastActivityDate
        ? activityDate
        : rows[0].lastActivityDate;
    await this.db
      .update(radarTopic)
      .set({
        lastActivityDate: nextDate,
        updatedAt: new Date(),
      })
      .where(eq(radarTopic.id, topicId));
  }

  private async getTopicLogs(topicId: string): Promise<TopicLogDto[]> {
    const rows: RadarTopicLogRow[] = await this.db
      .select()
      .from(radarTopicLog)
      .where(eq(radarTopicLog.topicId, topicId))
      .orderBy(desc(radarTopicLog.logDate), desc(radarTopicLog.createdAt))
      .limit(200);
    return rows.map((r: RadarTopicLogRow) => this.toTopicLogDto(r));
  }

  async createTopic(dto: CreateTopicDto): Promise<TopicDto> {
    const cleanName: string = dto.name.trim();
    if (!cleanName) {
      throw new BadRequestException('事项名称不能为空');
    }
    const topicParents = await this.getTopicParentsStore();
    const validParentId: string | null =
      dto.parentId !== undefined
        ? await this.validateParentIdForTopic(null, dto.parentId, topicParents)
        : null;

    const todayStr: string = this.getTodayCnDate();
    const randSuffix: string = Math.random().toString(36).slice(2, 8);
    const topicKey = `tp_manual_${Date.now()}_${randSuffix}`;

    const inserted: RadarTopicRow[] = await this.db
      .insert(radarTopic)
      .values({
        topicKey,
        name: cleanName,
        category: (dto.category ?? '版本迭代').trim() || '版本迭代',
        status: dto.status ?? 'active',
        summary: (dto.summary ?? '').trim(),
        owners: (dto.owners ?? '').trim(),
        leadOwner: (dto.leadOwner ?? '').trim(),
        contactsJson: JSON.stringify(this.sanitizeTopicContacts(dto.contacts)),
        lastActivityDate: todayStr,
      })
      .returning();

    if (validParentId) {
      topicParents[inserted[0].id] = validParentId;
      await this.saveTopicParentsStore(topicParents);
    }

    const topicOrder = await this.getTopicOrderStore();
    const bucketKey = validParentId ?? ROOT_ORDER_KEY;
    if (topicOrder[bucketKey] && topicOrder[bucketKey].length > 0) {
      topicOrder[bucketKey] = [
        inserted[0].id,
        ...topicOrder[bucketKey].filter((itemId: string) => itemId !== inserted[0].id),
      ];
      await this.saveTopicOrderStore(topicOrder);
    }

    this.logger.log(`Created topic ${inserted[0].id}: ${cleanName}`);
    return this.toTopicDto(inserted[0], [], false, validParentId);
  }

  async updateTopic(id: string, dto: UpdateTopicDto): Promise<TopicDto> {
    const existing: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .where(eq(radarTopic.id, id))
      .limit(1);

    if (!existing[0]) {
      throw new NotFoundException('事项不存在');
    }

    const topicParents = await this.getTopicParentsStore();
    const oldParentId: string | null = topicParents[id] ?? null;
    let nextParentId: string | null = oldParentId;
    if (dto.parentId !== undefined) {
      const validatedParentId = await this.validateParentIdForTopic(id, dto.parentId, topicParents);
      if (validatedParentId) {
        topicParents[id] = validatedParentId;
      } else {
        delete topicParents[id];
      }
      await this.saveTopicParentsStore(topicParents);
      nextParentId = validatedParentId;
    }

    if (oldParentId !== nextParentId) {
      const topicOrder = await this.getTopicOrderStore();
      const oldBucket = oldParentId ?? ROOT_ORDER_KEY;
      const newBucket = nextParentId ?? ROOT_ORDER_KEY;
      let orderChanged = false;
      if (topicOrder[oldBucket]) {
        const filtered = topicOrder[oldBucket].filter((itemId: string) => itemId !== id);
        if (filtered.length !== topicOrder[oldBucket].length) {
          topicOrder[oldBucket] = filtered;
          orderChanged = true;
        }
      }
      if (topicOrder[newBucket] && topicOrder[newBucket].length > 0 && !topicOrder[newBucket].includes(id)) {
        topicOrder[newBucket] = [id, ...topicOrder[newBucket]];
        orderChanged = true;
      }
      if (orderChanged) {
        await this.saveTopicOrderStore(topicOrder);
      }
    }

    const updated: RadarTopicRow[] = await this.db
      .update(radarTopic)
      .set({
        name: typeof dto.name === 'string' ? dto.name.trim() : existing[0].name,
        category: typeof dto.category === 'string' ? dto.category.trim() : existing[0].category,
        status: typeof dto.status === 'string' ? dto.status : existing[0].status,
        summary: typeof dto.summary === 'string' ? dto.summary.trim() : existing[0].summary,
        owners: typeof dto.owners === 'string' ? dto.owners.trim() : existing[0].owners,
        leadOwner:
          typeof dto.leadOwner === 'string' ? dto.leadOwner.trim() : existing[0].leadOwner,
        contactsJson: Array.isArray(dto.contacts)
          ? JSON.stringify(this.sanitizeTopicContacts(dto.contacts))
          : existing[0].contactsJson,
        lastActivityDate:
          typeof dto.lastActivityDate === 'string'
            ? dto.lastActivityDate.trim()
            : existing[0].lastActivityDate,
        updatedAt: new Date(),
      })
      .where(eq(radarTopic.id, id))
      .returning();

    let isPinned = false;
    if (typeof dto.pinned === 'boolean') {
      isPinned = await this.setPinnedId('topic', id, dto.pinned);
    } else {
      const store = await this.getPinnedStore();
      isPinned = store.topicIds.includes(id);
    }

    const logs: TopicLogDto[] = await this.getTopicLogs(id);
    return this.toTopicDto(updated[0], logs, isPinned, nextParentId);
  }

  async reorderTopic(dto: ReorderTopicDto): Promise<ReorderTopicResponse> {
    const existingRows: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .where(eq(radarTopic.id, dto.topicId))
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundException('事项不存在');
    }
    if (existing.status === 'suggested') {
      throw new BadRequestException('待确认事项暂不支持排序或归入文件夹');
    }

    const topicParents = await this.getTopicParentsStore();
    const oldParentId: string | null = topicParents[dto.topicId] ?? null;
    let nextParentId: string | null = oldParentId;
    if (dto.parentId !== undefined) {
      nextParentId = await this.validateParentIdForTopic(dto.topicId, dto.parentId, topicParents);
      if (nextParentId) {
        topicParents[dto.topicId] = nextParentId;
      } else {
        delete topicParents[dto.topicId];
      }
      await this.saveTopicParentsStore(topicParents);
    }

    const pinnedStore = await this.getPinnedStore();
    let pinnedChanged = false;
    if (typeof dto.pinned === 'boolean') {
      const currentlyPinned = pinnedStore.topicIds.includes(dto.topicId);
      if (dto.pinned && !currentlyPinned) {
        pinnedStore.topicIds = [dto.topicId, ...pinnedStore.topicIds];
        pinnedChanged = true;
      } else if (!dto.pinned && currentlyPinned) {
        pinnedStore.topicIds = pinnedStore.topicIds.filter((id: string) => id !== dto.topicId);
        pinnedChanged = true;
      }
    }

    const pinnedSet = new Set<string>(pinnedStore.topicIds);
    const pinnedTopicIndex = new Map<string, number>(
      pinnedStore.topicIds.map((id: string, idx: number) => [id, idx]),
    );

    const allTopicRows: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .orderBy(desc(radarTopic.lastActivityDate), desc(radarTopic.createdAt), asc(radarTopic.id))
      .limit(300);

    const resolvedParents = this.resolveTopicParentMap(allTopicRows, topicParents);
    const oldBucketKey = oldParentId ?? ROOT_ORDER_KEY;
    const newBucketKey = nextParentId ?? ROOT_ORDER_KEY;

    const orderStore = await this.getTopicOrderStore();
    if (oldBucketKey !== newBucketKey && orderStore[oldBucketKey]) {
      orderStore[oldBucketKey] = orderStore[oldBucketKey].filter(
        (id: string) => id !== dto.topicId,
      );
    }

    const orderIndexByBucket = new Map<string, Map<string, number>>();
    for (const [bucketKey, ids] of Object.entries(orderStore)) {
      orderIndexByBucket.set(
        bucketKey,
        new Map<string, number>(ids.map((id: string, idx: number) => [id, idx])),
      );
    }

    const bucketMembers = allTopicRows.filter(
      (tr: RadarTopicRow) =>
        tr.status !== 'suggested' && (resolvedParents.get(tr.id) ?? null) === nextParentId,
    );
    const bucketMemberIdSet = new Set<string>(bucketMembers.map((tr: RadarTopicRow) => tr.id));

    const baselineRows = bucketMembers
      .filter((tr: RadarTopicRow) => oldBucketKey === newBucketKey || tr.id !== dto.topicId)
      .sort((a: RadarTopicRow, b: RadarTopicRow) =>
        this.compareTopicRows(
          {
            id: a.id,
            status: isTopicStatus(a.status) ? a.status : 'active',
            lastActivityDate: a.lastActivityDate,
            createdAt: a.createdAt,
            pinned: pinnedSet.has(a.id),
            parentId: resolvedParents.get(a.id) ?? null,
          },
          {
            id: b.id,
            status: isTopicStatus(b.status) ? b.status : 'active',
            lastActivityDate: b.lastActivityDate,
            createdAt: b.createdAt,
            pinned: pinnedSet.has(b.id),
            parentId: resolvedParents.get(b.id) ?? null,
          },
          orderIndexByBucket,
          pinnedTopicIndex,
        ),
      );
    const baselineIds = baselineRows.map((tr: RadarTopicRow) => tr.id);

    const cleanOrderedIds = Array.from(
      new Set(dto.orderedIds.filter((id: string) => bucketMemberIdSet.has(id))),
    );
    if (bucketMemberIdSet.has(dto.topicId) && !cleanOrderedIds.includes(dto.topicId)) {
      cleanOrderedIds.push(dto.topicId);
    }

    const cleanWithoutMoved =
      oldBucketKey !== newBucketKey
        ? cleanOrderedIds.filter((id: string) => id !== dto.topicId)
        : cleanOrderedIds;
    const replaceSet = new Set<string>(cleanWithoutMoved);
    const baseWithoutMoved =
      oldBucketKey !== newBucketKey
        ? baselineIds
        : baselineIds;
    let cursor = 0;
    const mergedOrder: string[] = baseWithoutMoved.map((id: string) =>
      replaceSet.has(id) ? cleanWithoutMoved[cursor++] : id,
    );
    for (const extraId of cleanWithoutMoved) {
      if (!mergedOrder.includes(extraId)) {
        mergedOrder.push(extraId);
      }
    }

    if (bucketMemberIdSet.has(dto.topicId) && !mergedOrder.includes(dto.topicId)) {
      const movedIdx = cleanOrderedIds.indexOf(dto.topicId);
      let inserted = false;
      for (let i = movedIdx - 1; i >= 0; i -= 1) {
        const prevId = cleanOrderedIds[i];
        const pos = mergedOrder.indexOf(prevId);
        if (pos !== -1) {
          mergedOrder.splice(pos + 1, 0, dto.topicId);
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        for (let i = movedIdx + 1; i < cleanOrderedIds.length; i += 1) {
          const nextId = cleanOrderedIds[i];
          const pos = mergedOrder.indexOf(nextId);
          if (pos !== -1) {
            mergedOrder.splice(pos, 0, dto.topicId);
            inserted = true;
            break;
          }
        }
      }
      if (!inserted) {
        mergedOrder.push(dto.topicId);
      }
    }

    orderStore[newBucketKey] = mergedOrder;
    await this.saveTopicOrderStore(orderStore);

    // Sync relative order of pinned items in this bucket so pinned sort matches custom order
    const bucketPinnedOrder = mergedOrder.filter((id: string) => pinnedSet.has(id));
    if (bucketPinnedOrder.length >= 2) {
      const bucketPinnedSet = new Set<string>(bucketPinnedOrder);
      let pCursor = 0;
      const nextGlobalPinned = pinnedStore.topicIds.map((id: string) =>
        bucketPinnedSet.has(id) ? bucketPinnedOrder[pCursor++] : id,
      );
      const changed = nextGlobalPinned.some(
        (id: string, idx: number) => id !== pinnedStore.topicIds[idx],
      );
      if (changed) {
        pinnedStore.topicIds = nextGlobalPinned;
        pinnedChanged = true;
      }
    }

    if (pinnedChanged) {
      await this.savePinnedStore(pinnedStore);
    }

    const logs: TopicLogDto[] = await this.getTopicLogs(dto.topicId);
    const topicDto = this.toTopicDto(
      existing,
      logs,
      pinnedStore.topicIds.includes(dto.topicId),
      nextParentId,
    );
    this.logger.log(
      `Reordered topic ${dto.topicId} -> parent=${nextParentId ?? 'root'}, count=${mergedOrder.length}`,
    );
    return { ok: true, topic: topicDto };
  }

  async mergeTopic(sourceId: string, targetTopicId: string): Promise<TopicDto> {
    if (sourceId === targetTopicId) {
      throw new BadRequestException('不能将事项合并到自身');
    }
    const [sourceRows, targetRows] = await Promise.all([
      this.db.select().from(radarTopic).where(eq(radarTopic.id, sourceId)).limit(1),
      this.db.select().from(radarTopic).where(eq(radarTopic.id, targetTopicId)).limit(1),
    ]);
    if (!sourceRows[0]) {
      throw new NotFoundException('待合并的源事项不存在');
    }
    if (!targetRows[0]) {
      throw new NotFoundException('目标事项不存在');
    }

    await this.db
      .update(radarTopicLog)
      .set({ topicId: targetTopicId, updatedAt: new Date() })
      .where(eq(radarTopicLog.topicId, sourceId));

    await this.db
      .update(radarItem)
      .set({ topicId: targetTopicId, updatedAt: new Date() })
      .where(eq(radarItem.topicId, sourceId));

    const srcDate: string = sourceRows[0].lastActivityDate || '';
    const dstDate: string = targetRows[0].lastActivityDate || '';
    const latestDate: string = srcDate > dstDate ? srcDate : dstDate;

    const mergedContacts: TopicContact[] = this.sanitizeTopicContacts([
      ...this.parseTopicContacts(targetRows[0].contactsJson),
      ...this.parseTopicContacts(sourceRows[0].contactsJson),
    ]);

    const updatedTarget: RadarTopicRow[] = await this.db
      .update(radarTopic)
      .set({
        lastActivityDate: latestDate,
        summary: targetRows[0].summary || sourceRows[0].summary,
        owners: targetRows[0].owners || sourceRows[0].owners,
        leadOwner: targetRows[0].leadOwner || sourceRows[0].leadOwner,
        contactsJson: JSON.stringify(mergedContacts),
        updatedAt: new Date(),
      })
      .where(eq(radarTopic.id, targetTopicId))
      .returning();

    await this.db.delete(radarTopic).where(eq(radarTopic.id, sourceId));
    await this.setPinnedId('topic', sourceId, false);

    const topicParents = await this.getTopicParentsStore();
    let parentsChanged = false;
    if (topicParents[sourceId]) {
      delete topicParents[sourceId];
      parentsChanged = true;
    }
    const targetIsChild = Boolean(topicParents[targetTopicId]);
    for (const [cid, pid] of Object.entries(topicParents)) {
      if (pid === sourceId) {
        if (!targetIsChild && cid !== targetTopicId) {
          topicParents[cid] = targetTopicId;
        } else {
          delete topicParents[cid];
        }
        parentsChanged = true;
      }
    }
    if (parentsChanged) {
      await this.saveTopicParentsStore(topicParents);
    }

    const topicOrder = await this.getTopicOrderStore();
    let orderChanged = false;
    const migratedChildren = topicOrder[sourceId] ?? [];
    if (topicOrder[sourceId]) {
      delete topicOrder[sourceId];
      orderChanged = true;
    }
    if (migratedChildren.length > 0 && !targetIsChild) {
      const validMigrated = migratedChildren.filter(
        (cid: string) => topicParents[cid] === targetTopicId && cid !== targetTopicId,
      );
      if (validMigrated.length > 0) {
        const existingTargetOrder = topicOrder[targetTopicId] ?? [];
        topicOrder[targetTopicId] = Array.from(new Set([...existingTargetOrder, ...validMigrated]));
        orderChanged = true;
      }
    }
    for (const [bKey, ids] of Object.entries(topicOrder)) {
      const filtered = ids.filter((itemId: string) => itemId !== sourceId);
      if (filtered.length !== ids.length) {
        topicOrder[bKey] = filtered;
        orderChanged = true;
      }
    }
    if (orderChanged) {
      await this.saveTopicOrderStore(topicOrder);
    }

    const store = await this.getPinnedStore();
    const targetPinned = store.topicIds.includes(targetTopicId);
    const logs: TopicLogDto[] = await this.getTopicLogs(targetTopicId);
    this.logger.log(`Merged topic ${sourceId} into ${targetTopicId}`);
    return this.toTopicDto(updatedTarget[0], logs, targetPinned, topicParents[targetTopicId] ?? null);
  }

  async deleteTopic(id: string): Promise<DeleteTopicResponse> {
    const existing: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .where(eq(radarTopic.id, id))
      .limit(1);

    if (!existing[0]) {
      throw new NotFoundException('事项不存在');
    }

    await this.db
      .update(radarItem)
      .set({ topicId: null, updatedAt: new Date() })
      .where(eq(radarItem.topicId, id));

    await this.db.delete(radarTopicLog).where(eq(radarTopicLog.topicId, id));
    await this.db.delete(radarTopic).where(eq(radarTopic.id, id));
    await this.setPinnedId('topic', id, false);

    const topicParents = await this.getTopicParentsStore();
    let parentsChanged = false;
    if (topicParents[id]) {
      delete topicParents[id];
      parentsChanged = true;
    }
    for (const [cid, pid] of Object.entries(topicParents)) {
      if (pid === id) {
        delete topicParents[cid];
        parentsChanged = true;
      }
    }
    if (parentsChanged) {
      await this.saveTopicParentsStore(topicParents);
    }

    const topicOrder = await this.getTopicOrderStore();
    let orderChanged = false;
    if (topicOrder[id]) {
      delete topicOrder[id];
      orderChanged = true;
    }
    for (const [bKey, ids] of Object.entries(topicOrder)) {
      const filtered = ids.filter((itemId: string) => itemId !== id);
      if (filtered.length !== ids.length) {
        topicOrder[bKey] = filtered;
        orderChanged = true;
      }
    }
    if (orderChanged) {
      await this.saveTopicOrderStore(topicOrder);
    }

    this.logger.log(`Deleted topic ${id}`);
    return { ok: true, id };
  }

  async createTopicLog(topicId: string, dto: CreateTopicLogDto): Promise<TopicLogDto> {
    const topicRows: RadarTopicRow[] = await this.db
      .select()
      .from(radarTopic)
      .where(eq(radarTopic.id, topicId))
      .limit(1);
    if (!topicRows[0]) {
      throw new NotFoundException('所属事项不存在');
    }

    const logDate: string = (dto.logDate ?? this.getTodayCnDate()).trim() || this.getTodayCnDate();
    const content: string = dto.content.trim();
    if (!content) {
      throw new BadRequestException('进展内容不能为空');
    }

    const randSuffix: string = Math.random().toString(36).slice(2, 8);
    const logKey = `tl_manual_${Date.now()}_${randSuffix}`;
    const sourceType = dto.sourceType ?? 'manual';

    const inserted: RadarTopicLogRow[] = await this.db
      .insert(radarTopicLog)
      .values({
        logKey,
        topicId,
        logDate,
        content,
        sourceType,
        sourceLabel: sourceType === 'manual' ? '网页端记录' : '飞书同步',
        sourceUrl: '',
        sourceContext: '',
        sourceImages: '[]',
      })
      .returning();

    await this.bumpTopicActivityDate(topicId, logDate);
    return this.toTopicLogDto(inserted[0]);
  }

  async updateTopicLog(id: string, dto: UpdateTopicLogDto): Promise<TopicLogDto> {
    const existing: RadarTopicLogRow[] = await this.db
      .select()
      .from(radarTopicLog)
      .where(eq(radarTopicLog.id, id))
      .limit(1);

    if (!existing[0]) {
      throw new NotFoundException('进度记录不存在');
    }

    const nextDate: string =
      typeof dto.logDate === 'string' ? dto.logDate.trim() : existing[0].logDate;
    const nextContent: string =
      typeof dto.content === 'string' ? dto.content.trim() : existing[0].content;

    const updated: RadarTopicLogRow[] = await this.db
      .update(radarTopicLog)
      .set({
        logDate: nextDate,
        content: nextContent,
        updatedAt: new Date(),
      })
      .where(eq(radarTopicLog.id, id))
      .returning();

    await this.bumpTopicActivityDate(existing[0].topicId, nextDate);
    return this.toTopicLogDto(updated[0]);
  }

  async deleteTopicLog(id: string): Promise<DeleteTopicLogResponse> {
    const deleted: RadarTopicLogRow[] = await this.db
      .delete(radarTopicLog)
      .where(eq(radarTopicLog.id, id))
      .returning();

    if (!deleted[0]) {
      throw new NotFoundException('进度记录不存在');
    }
    return { ok: true, id };
  }

  private maskApiKey(key: string): string {
    const clean = key.trim();
    if (!clean) return '';
    if (clean.length <= 8) return '****';
    return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
  }

  private normalizeChatCompletionsUrl(apiBase: string): string {
    const raw = apiBase.trim().replace(/\/+$/, '');
    if (!raw) return '';
    if (raw.endsWith('/chat/completions')) return raw;
    try {
      const parsed = new URL(raw);
      const path = parsed.pathname.replace(/\/+$/, '');
      if (!path) return `${raw}/v1/chat/completions`;
      return `${raw}/chat/completions`;
    } catch {
      return `${raw}/chat/completions`;
    }
  }

  private normalizeModelsUrl(apiBase: string): string {
    let raw = apiBase.trim().replace(/\/+$/, '');
    if (!raw) return '';
    if (raw.endsWith('/chat/completions')) {
      raw = raw.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
    }
    if (raw.endsWith('/models')) return raw;
    try {
      const parsed = new URL(raw);
      const path = parsed.pathname.replace(/\/+$/, '');
      if (!path) return `${raw}/v1/models`;
      return `${raw}/models`;
    } catch {
      return `${raw}/models`;
    }
  }

  private sanitizeRawSites(
    rawSites: unknown,
  ): Array<{ id: string; name: string; apiBase: string; model: string; apiKey: string }> {
    if (!Array.isArray(rawSites)) return [];
    const seen = new Set<string>();
    const list: Array<{ id: string; name: string; apiBase: string; model: string; apiKey: string }> =
      [];
    for (const entry of rawSites) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as {
        id?: unknown;
        name?: unknown;
        api_base?: unknown;
        apiBase?: unknown;
        model?: unknown;
        api_key?: unknown;
        apiKey?: unknown;
      };
      const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 64) : '';
      const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 48) : '';
      const rawBase =
        typeof obj.apiBase === 'string'
          ? obj.apiBase
          : typeof obj.api_base === 'string'
            ? obj.api_base
            : '';
      const apiBase = rawBase.trim().slice(0, 300);
      if (!id || !name || !apiBase || seen.has(id)) continue;
      seen.add(id);
      const model = typeof obj.model === 'string' ? obj.model.trim().slice(0, 160) : '';
      const rawKey =
        typeof obj.apiKey === 'string'
          ? obj.apiKey
          : typeof obj.api_key === 'string'
            ? obj.api_key
            : '';
      const apiKey = rawKey.trim().slice(0, 300);
      list.push({ id, name, apiBase, model, apiKey });
      if (list.length >= 30) break;
    }
    return list;
  }

  private toSiteDtos(
    rawSites: Array<{ id: string; name: string; apiBase: string; model: string; apiKey: string }>,
  ): LlmSiteDto[] {
    return rawSites.map((s) => ({
      id: s.id,
      name: s.name,
      apiBase: s.apiBase,
      model: s.model,
      hasApiKey: s.apiKey.length > 0,
      apiKeyMasked: this.maskApiKey(s.apiKey),
    }));
  }

  private async getStoredLlmConfig(): Promise<{
    provider: LlmProvider;
    apiBase: string;
    apiKey: string;
    model: string;
    timeoutSec: number;
    updatedAt: string;
    activeSiteId: string;
    customSites: Array<{ id: string; name: string; apiBase: string; model: string; apiKey: string }>;
  }> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, LLM_CONFIG_META_KEY))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return {
        provider: 'auto',
        apiBase: '',
        apiKey: '',
        model: '',
        timeoutSec: 45,
        updatedAt: '',
        activeSiteId: '',
        customSites: [],
      };
    }

    let parsed: Record<string, unknown> = {};
    try {
      const raw: unknown = JSON.parse(row.coreGroupsJson || '{}');
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }

    const rawProvider = typeof parsed.provider === 'string' ? parsed.provider.trim() : 'auto';
    const provider: LlmProvider = isLlmProvider(rawProvider) ? rawProvider : 'auto';
    const apiBase = typeof parsed.api_base === 'string' ? parsed.api_base.trim() : '';
    const apiKey = typeof parsed.api_key === 'string' ? parsed.api_key.trim() : '';
    const model = typeof parsed.model === 'string' ? parsed.model.trim() : '';
    const rawTimeout = typeof parsed.timeout_sec === 'number' ? parsed.timeout_sec : 45;
    const timeoutSec = Math.max(5, Math.min(180, Math.round(rawTimeout)));
    const activeSiteId =
      typeof parsed.active_site_id === 'string' ? parsed.active_site_id.trim().slice(0, 64) : '';
    const customSites = this.sanitizeRawSites(parsed.custom_sites);

    return {
      provider,
      apiBase,
      apiKey,
      model,
      timeoutSec,
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
      activeSiteId,
      customSites,
    };
  }

  async getLlmConfig(): Promise<LlmConfigDto> {
    const stored = await this.getStoredLlmConfig();
    return {
      provider: stored.provider,
      apiBase: stored.apiBase,
      model: stored.model,
      timeoutSec: stored.timeoutSec,
      hasApiKey: stored.apiKey.length > 0,
      apiKeyMasked: this.maskApiKey(stored.apiKey),
      updatedAt: stored.updatedAt,
      activeSiteId: stored.activeSiteId,
      customSites: this.toSiteDtos(stored.customSites),
    };
  }

  async updateLlmConfig(dto: UpdateLlmConfigDto): Promise<LlmConfigDto> {
    const prev = await this.getStoredLlmConfig();

    const nextProvider: LlmProvider =
      typeof dto.provider === 'string' && isLlmProvider(dto.provider) ? dto.provider : prev.provider;
    const nextApiBase =
      typeof dto.apiBase === 'string' ? dto.apiBase.trim() : prev.apiBase;

    if (nextApiBase && !/^https?:\/\//i.test(nextApiBase)) {
      throw new BadRequestException('接口地址需以 http:// 或 https:// 开头');
    }

    const incomingKey = typeof dto.apiKey === 'string' ? dto.apiKey.trim() : '';
    const nextModel = typeof dto.model === 'string' ? dto.model.trim() : prev.model;
    const nextTimeout =
      typeof dto.timeoutSec === 'number'
        ? Math.max(5, Math.min(180, Math.round(dto.timeoutSec)))
        : prev.timeoutSec;
    const nextActiveSiteId =
      typeof dto.activeSiteId === 'string'
        ? dto.activeSiteId.trim().slice(0, 64)
        : prev.activeSiteId;

    const prevSiteMap = new Map(prev.customSites.map((s) => [s.id, s]));
    let nextCustomSites = prev.customSites;

    if (Array.isArray(dto.customSites)) {
      const seen = new Set<string>();
      nextCustomSites = [];
      for (const item of dto.customSites) {
        const sid = item.id.trim().slice(0, 64);
        const sname = item.name.trim().slice(0, 48);
        const sbase = item.apiBase.trim().slice(0, 300);
        if (!sid || !sname || !sbase || seen.has(sid)) continue;
        if (!/^https?:\/\//i.test(sbase)) {
          throw new BadRequestException(`站点「${sname}」地址需以 http:// 或 https:// 开头`);
        }
        seen.add(sid);
        const prevSite = prevSiteMap.get(sid);
        const itemKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
        let finalSiteKey = prevSite?.apiKey ?? '';
        if (item.clearApiKey && !itemKey) {
          finalSiteKey = '';
        } else if (itemKey) {
          finalSiteKey = itemKey;
        }
        nextCustomSites.push({
          id: sid,
          name: sname,
          apiBase: sbase,
          model: typeof item.model === 'string' ? item.model.trim().slice(0, 160) : '',
          apiKey: finalSiteKey,
        });
        if (nextCustomSites.length >= 30) break;
      }
    }

    const activeCustomSite = nextCustomSites.find((s) => s.id === nextActiveSiteId);
    if (activeCustomSite) {
      if (nextApiBase) activeCustomSite.apiBase = nextApiBase;
      if (nextModel) activeCustomSite.model = nextModel;
      if (dto.clearApiKey && !incomingKey) {
        activeCustomSite.apiKey = '';
      } else if (incomingKey) {
        activeCustomSite.apiKey = incomingKey;
      }
    }

    let nextApiKey = prev.apiKey;
    if (dto.clearApiKey && !incomingKey) {
      nextApiKey = '';
    } else if (incomingKey) {
      nextApiKey = incomingKey;
    } else if (activeCustomSite) {
      nextApiKey = activeCustomSite.apiKey;
    }

    const serialized = JSON.stringify({
      provider: nextProvider,
      api_base: nextApiBase,
      api_key: nextApiKey,
      model: nextModel,
      timeout_sec: nextTimeout,
      active_site_id: nextActiveSiteId,
      custom_sites: nextCustomSites.map((s) => ({
        id: s.id,
        name: s.name,
        api_base: s.apiBase,
        model: s.model,
        api_key: s.apiKey,
      })),
    });

    const now = new Date();
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: LLM_CONFIG_META_KEY,
        lastRunDisplay: '',
        windowLabel: '',
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          coreGroupsJson: serialized,
          updatedAt: now,
        },
      });

    return {
      provider: nextProvider,
      apiBase: nextApiBase,
      model: nextModel,
      timeoutSec: nextTimeout,
      hasApiKey: nextApiKey.length > 0,
      apiKeyMasked: this.maskApiKey(nextApiKey),
      updatedAt: now.toISOString(),
      activeSiteId: nextActiveSiteId,
      customSites: this.toSiteDtos(nextCustomSites),
    };
  }

  private resolveKeyWithSiteFallback(
    stored: Awaited<ReturnType<RadarService['getStoredLlmConfig']>>,
    incomingKey?: string,
    siteId?: string,
  ): string {
    const cleanIncoming = typeof incomingKey === 'string' ? incomingKey.trim() : '';
    if (cleanIncoming) return cleanIncoming;
    const targetSiteId = typeof siteId === 'string' ? siteId.trim() : '';
    if (targetSiteId) {
      const matched = stored.customSites.find((s) => s.id === targetSiteId);
      if (matched?.apiKey) return matched.apiKey;
    }
    return stored.apiKey;
  }

  async testLlmConfig(dto: TestLlmConfigDto): Promise<TestLlmConfigResponse> {
    const stored = await this.getStoredLlmConfig();
    const apiBase = (typeof dto.apiBase === 'string' ? dto.apiBase.trim() : '') || stored.apiBase;
    const apiKey = this.resolveKeyWithSiteFallback(stored, dto.apiKey, dto.siteId);
    const model = (typeof dto.model === 'string' ? dto.model.trim() : '') || stored.model;
    const endpoint = this.normalizeChatCompletionsUrl(apiBase);

    if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
      return {
        ok: false,
        latencyMs: 0,
        endpoint,
        model,
        reply: '',
        message: '接口地址需以 http:// 或 https:// 开头',
      };
    }
    if (!apiKey) {
      return {
        ok: false,
        latencyMs: 0,
        endpoint,
        model,
        reply: '',
        message: '请先填写 API Key',
      };
    }
    if (!model) {
      return {
        ok: false,
        latencyMs: 0,
        endpoint,
        model,
        reply: '',
        message: '请先填写模型名称（Model）',
      };
    }

    const controller = new AbortController();
    const timeoutMs = Math.max(5000, Math.min(20000, (dto.timeoutSec ?? stored.timeoutSec) * 1000));
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startMs = Date.now();

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'User-Agent': 'OffworkRadar/1.0',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          max_tokens: 16,
          temperature: 0,
        }),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - startMs;
      const rawText = await resp.text();
      if (!resp.ok) {
        const cleanErr = rawText.replaceAll(apiKey, '***').slice(0, 200);
        return {
          ok: false,
          latencyMs,
          endpoint,
          model,
          reply: '',
          message: `连接失败（${latencyMs} ms）：HTTP ${resp.status} ${cleanErr}`.trim(),
        };
      }

      let parsed: Record<string, unknown> = {};
      try {
        const jsonObj: unknown = JSON.parse(rawText);
        if (jsonObj && typeof jsonObj === 'object') {
          parsed = jsonObj as Record<string, unknown>;
        }
      } catch {
        return {
          ok: false,
          latencyMs,
          endpoint,
          model,
          reply: '',
          message: `连接失败（${latencyMs} ms）：返回内容不是有效的 JSON`,
        };
      }

      const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
      const firstChoice =
        choices[0] && typeof choices[0] === 'object'
          ? (choices[0] as { message?: { content?: unknown } })
          : undefined;
      if (!firstChoice) {
        return {
          ok: false,
          latencyMs,
          endpoint,
          model,
          reply: '',
          message: `返回缺少 choices 字段（${latencyMs} ms），请确认接口兼容 OpenAI Chat Completions`,
        };
      }

      const replyText =
        typeof firstChoice.message?.content === 'string'
          ? firstChoice.message.content.trim().slice(0, 120)
          : '';
      const respModel =
        typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : model;

      return {
        ok: true,
        latencyMs,
        endpoint,
        model: respModel,
        reply: replyText || 'OK',
        message: `连接成功（${latencyMs} ms，模型：${respModel}）`,
      };
    } catch (err: unknown) {
      const latencyMs = Date.now() - startMs;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const cleanMsg = rawMsg.replaceAll(apiKey, '***').slice(0, 200);
      return {
        ok: false,
        latencyMs,
        endpoint,
        model,
        reply: '',
        message: `连接失败（${latencyMs} ms）：${cleanMsg}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchLlmModels(dto: FetchLlmModelsDto): Promise<FetchLlmModelsResponse> {
    const stored = await this.getStoredLlmConfig();
    const apiBase = (typeof dto.apiBase === 'string' ? dto.apiBase.trim() : '') || stored.apiBase;
    const apiKey = this.resolveKeyWithSiteFallback(stored, dto.apiKey, dto.siteId);
    const endpoint = this.normalizeModelsUrl(apiBase);

    if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
      return {
        ok: false,
        models: [],
        endpoint,
        latencyMs: 0,
        message: '接口地址需以 http:// 或 https:// 开头',
      };
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'OffworkRadar/1.0',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const controller = new AbortController();
    const timeoutMs = Math.max(5000, Math.min(20000, (dto.timeoutSec ?? stored.timeoutSec) * 1000));
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startMs = Date.now();

    try {
      const resp = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      const latencyMs = Date.now() - startMs;
      const rawText = await resp.text();
      if (!resp.ok) {
        const cleanErr = apiKey ? rawText.replaceAll(apiKey, '***') : rawText;
        return {
          ok: false,
          models: [],
          endpoint,
          latencyMs,
          message: `拉取模型失败（${latencyMs} ms）：HTTP ${resp.status} ${cleanErr.slice(0, 200)}`.trim(),
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return {
          ok: false,
          models: [],
          endpoint,
          latencyMs,
          message: `拉取模型失败（${latencyMs} ms）：返回内容不是有效的 JSON`,
        };
      }

      let rawItems: unknown[] = [];
      if (Array.isArray(parsed)) {
        rawItems = parsed;
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as { data?: unknown; models?: unknown };
        if (Array.isArray(obj.data)) rawItems = obj.data;
        else if (Array.isArray(obj.models)) rawItems = obj.models;
      }

      const seen = new Set<string>();
      const models: string[] = [];
      for (const entry of rawItems) {
        let mid = '';
        if (typeof entry === 'string') {
          mid = entry.trim();
        } else if (entry && typeof entry === 'object') {
          const mobj = entry as { id?: unknown; name?: unknown };
          if (typeof mobj.id === 'string') mid = mobj.id.trim();
          else if (typeof mobj.name === 'string') mid = mobj.name.trim();
        }
        if (mid && !seen.has(mid)) {
          seen.add(mid);
          models.push(mid);
          if (models.length >= 500) break;
        }
      }

      if (models.length === 0) {
        return {
          ok: false,
          models: [],
          endpoint,
          latencyMs,
          message: `接口已响应（${latencyMs} ms），但未返回可用模型列表（可手动填写模型名）`,
        };
      }

      return {
        ok: true,
        models,
        endpoint,
        latencyMs,
        message: `成功拉取 ${models.length} 个模型（${latencyMs} ms）`,
      };
    } catch (err: unknown) {
      const latencyMs = Date.now() - startMs;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const cleanMsg = (apiKey ? rawMsg.replaceAll(apiKey, '***') : rawMsg).slice(0, 200);
      return {
        ok: false,
        models: [],
        endpoint,
        latencyMs,
        message: `拉取模型失败（${latencyMs} ms）：${cleanMsg}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private sanitizeTopicScanPreview(raw: unknown): TopicScanPreviewDto | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const rawStatus = typeof obj.suggestedStatus === 'string' ? obj.suggestedStatus : 'active';
    const suggestedStatus: 'active' | 'blocked' | 'on_hold' =
      rawStatus === 'blocked' || rawStatus === 'on_hold' ? rawStatus : 'active';

    const keywords: string[] = Array.isArray(obj.keywords)
      ? obj.keywords
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 40))
          .slice(0, 12)
      : [];

    const warnings: string[] = Array.isArray(obj.warnings)
      ? obj.warnings
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 200))
          .slice(0, 10)
      : [];

    const proposedLogs: TopicScanProposedLog[] = [];
    if (Array.isArray(obj.proposedLogs)) {
      for (const item of obj.proposedLogs) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const content = typeof r.content === 'string' ? r.content.trim().slice(0, 2000) : '';
        if (!content) continue;
        proposedLogs.push({
          id:
            typeof r.id === 'string' && r.id.trim()
              ? r.id.trim().slice(0, 64)
              : `plog_${proposedLogs.length + 1}`,
          logDate:
            typeof r.logDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.logDate.trim())
              ? r.logDate.trim()
              : this.getTodayCnDate(),
          content,
          sourceLabel: typeof r.sourceLabel === 'string' ? r.sourceLabel.trim().slice(0, 160) : '',
          sourceUrl: typeof r.sourceUrl === 'string' ? r.sourceUrl.trim().slice(0, 1000) : '',
          sourceContext:
            typeof r.sourceContext === 'string' ? r.sourceContext.trim().slice(0, 4000) : '',
        });
        if (proposedLogs.length >= 25) break;
      }
    }

    const matchedTodos: TopicScanMatchedTodo[] = [];
    if (Array.isArray(obj.matchedTodos)) {
      for (const item of obj.matchedTodos) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const todoId = typeof r.todoId === 'string' ? r.todoId.trim() : '';
        const title = typeof r.title === 'string' ? r.title.trim().slice(0, 500) : '';
        if (!todoId || !title) continue;
        matchedTodos.push({
          todoId,
          title,
          category: typeof r.category === 'string' ? r.category.trim().slice(0, 64) : '日常协作',
          dueDate: typeof r.dueDate === 'string' ? r.dueDate.trim().slice(0, 32) : '待定',
          currentTopicId:
            typeof r.currentTopicId === 'string' && r.currentTopicId.trim()
              ? r.currentTopicId.trim()
              : null,
          currentTopicName:
            typeof r.currentTopicName === 'string' ? r.currentTopicName.trim().slice(0, 120) : '',
          reason: typeof r.reason === 'string' ? r.reason.trim().slice(0, 240) : '',
        });
        if (matchedTodos.length >= 30) break;
      }
    }

    const newTodos: TopicScanNewTodo[] = [];
    if (Array.isArray(obj.newTodos)) {
      for (const item of obj.newTodos) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const title = typeof r.title === 'string' ? r.title.trim().slice(0, 500) : '';
        if (!title) continue;
        const rawPrio = typeof r.priority === 'string' ? r.priority : 'medium';
        newTodos.push({
          id:
            typeof r.id === 'string' && r.id.trim()
              ? r.id.trim().slice(0, 64)
              : `ntodo_${newTodos.length + 1}`,
          title,
          category: typeof r.category === 'string' ? r.category.trim().slice(0, 64) : '版本迭代',
          subTag: typeof r.subTag === 'string' ? r.subTag.trim().slice(0, 64) : '常规',
          priority: isRadarPriority(rawPrio) ? rawPrio : 'medium',
          dueDate: typeof r.dueDate === 'string' ? r.dueDate.trim().slice(0, 32) : '待定',
          prepare: typeof r.prepare === 'string' ? r.prepare.trim().slice(0, 300) : '',
          askWho: typeof r.askWho === 'string' ? r.askWho.trim().slice(0, 200) : '',
          sourceLabel: typeof r.sourceLabel === 'string' ? r.sourceLabel.trim().slice(0, 160) : '',
          sourceUrl: typeof r.sourceUrl === 'string' ? r.sourceUrl.trim().slice(0, 1000) : '',
          sourceContext:
            typeof r.sourceContext === 'string' ? r.sourceContext.trim().slice(0, 4000) : '',
        });
        if (newTodos.length >= 20) break;
      }
    }

    return {
      cacheKey: typeof obj.cacheKey === 'string' ? obj.cacheKey.trim().slice(0, 80) : '',
      engine: typeof obj.engine === 'string' ? obj.engine.trim().slice(0, 64) : '',
      keywords,
      feishuScannedCount:
        typeof obj.feishuScannedCount === 'number' && Number.isFinite(obj.feishuScannedCount)
          ? Math.max(0, Math.round(obj.feishuScannedCount))
          : 0,
      feishuChatCount:
        typeof obj.feishuChatCount === 'number' && Number.isFinite(obj.feishuChatCount)
          ? Math.max(0, Math.round(obj.feishuChatCount))
          : 0,
      todosScannedCount:
        typeof obj.todosScannedCount === 'number' && Number.isFinite(obj.todosScannedCount)
          ? Math.max(0, Math.round(obj.todosScannedCount))
          : 0,
      suggestedSummary:
        typeof obj.suggestedSummary === 'string' ? obj.suggestedSummary.trim().slice(0, 1000) : '',
      suggestedStatus,
      suggestedLeadOwner:
        typeof obj.suggestedLeadOwner === 'string' ? obj.suggestedLeadOwner.trim().slice(0, 120) : '',
      suggestedContacts: this.sanitizeTopicContacts(obj.suggestedContacts as TopicContact[]),
      proposedLogs,
      matchedTodos,
      newTodos,
      warnings,
    };
  }

  private parseTopicScanJob(rawJson: string | null | undefined): TopicScanJobDto {
    const empty: TopicScanJobDto = {
      requestId: '',
      status: 'idle',
      mode: 'full',
      topicId: null,
      name: '',
      category: '',
      parentId: null,
      parentName: '',
      scanPrompt: '',
      lookbackDays: 14,
      reuseCacheKey: '',
      rerollCount: 0,
      requestedAt: '',
      startedAt: '',
      finishedAt: '',
      message: '',
      result: null,
    };
    if (!rawJson) return empty;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
      const obj = parsed as Record<string, unknown>;
      const rawStatus = typeof obj.status === 'string' ? obj.status : 'idle';
      return {
        requestId: typeof obj.requestId === 'string' ? obj.requestId : '',
        status: isTopicScanStatus(rawStatus) ? rawStatus : 'idle',
        mode: obj.mode === 'todos_only' ? 'todos_only' : 'full',
        topicId: typeof obj.topicId === 'string' && obj.topicId.trim() ? obj.topicId.trim() : null,
        name: typeof obj.name === 'string' ? obj.name : '',
        category: typeof obj.category === 'string' ? obj.category : '',
        parentId:
          typeof obj.parentId === 'string' && obj.parentId.trim() ? obj.parentId.trim() : null,
        parentName: typeof obj.parentName === 'string' ? obj.parentName : '',
        scanPrompt: typeof obj.scanPrompt === 'string' ? obj.scanPrompt : '',
        lookbackDays:
          typeof obj.lookbackDays === 'number' && Number.isFinite(obj.lookbackDays)
            ? Math.max(1, Math.min(60, Math.round(obj.lookbackDays)))
            : 14,
        reuseCacheKey: typeof obj.reuseCacheKey === 'string' ? obj.reuseCacheKey : '',
        rerollCount:
          typeof obj.rerollCount === 'number' && Number.isFinite(obj.rerollCount)
            ? Math.max(0, Math.round(obj.rerollCount))
            : 0,
        requestedAt: typeof obj.requestedAt === 'string' ? obj.requestedAt : '',
        startedAt: typeof obj.startedAt === 'string' ? obj.startedAt : '',
        finishedAt: typeof obj.finishedAt === 'string' ? obj.finishedAt : '',
        message: typeof obj.message === 'string' ? obj.message : '',
        result: this.sanitizeTopicScanPreview(obj.result),
      };
    } catch {
      return empty;
    }
  }

  private async saveTopicScanJob(job: TopicScanJobDto): Promise<TopicScanJobDto> {
    const serialized = JSON.stringify(job);
    const tsDisplay = job.finishedAt || job.startedAt || job.requestedAt;
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: TOPIC_SCAN_META_KEY,
        lastRunDisplay: tsDisplay,
        windowLabel: job.status,
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          lastRunDisplay: tsDisplay,
          windowLabel: job.status,
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });
    return job;
  }

  async getTopicScanStatus(): Promise<TopicScanJobDto> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, TOPIC_SCAN_META_KEY))
      .limit(1);
    if (!rows[0]) return this.parseTopicScanJob('');
    return this.parseTopicScanJob(rows[0].coreGroupsJson);
  }

  async startTopicScan(dto: StartTopicScanDto): Promise<TopicScanJobDto> {
    const cleanName = dto.name.trim();
    if (!cleanName) {
      throw new BadRequestException('事项标题不能为空');
    }
    let resolvedParentName = (dto.parentName ?? '').trim();
    if (dto.parentId && !resolvedParentName) {
      const pRows = await this.db
        .select({ name: radarTopic.name })
        .from(radarTopic)
        .where(eq(radarTopic.id, dto.parentId))
        .limit(1);
      if (pRows[0]) {
        resolvedParentName = pRows[0].name;
      }
    }

    const nowMs = Date.now();
    const isReroll = Boolean(dto.reuseCacheKey && dto.reuseCacheKey.trim());
    const job: TopicScanJobDto = {
      requestId: `tscan_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      status: 'pending',
      mode: 'full',
      topicId: dto.topicId ?? null,
      name: cleanName,
      category: (dto.category ?? '版本迭代').trim() || '版本迭代',
      parentId: dto.parentId ?? null,
      parentName: resolvedParentName,
      scanPrompt: (dto.scanPrompt ?? '').trim(),
      lookbackDays: dto.lookbackDays ?? 14,
      reuseCacheKey: (dto.reuseCacheKey ?? '').trim(),
      rerollCount: dto.rerollCount ?? 0,
      requestedAt: new Date(nowMs).toISOString(),
      startedAt: '',
      finishedAt: '',
      message: isReroll
        ? '已发送快 Roll 提炼请求，正在基于已扫描线索重新整理...'
        : '已发送定向扫描请求，等待电脑端搜索飞书与待办...',
      result: null,
    };

    await this.saveTopicScanJob(job);
    this.logger.log(`Queued topic AI scan ${job.requestId} (${job.name})`);
    return job;
  }

  private extractTopicMatchProfile(
    cleanName: string,
    parentName: string,
    cleanPrompt: string,
  ): {
    exactTerms: string[];
    coreTerms: string[];
    promptTerms: string[];
    excludeTerms: string[];
    contextTerms: string[];
  } {
    const genericWords = new Set<string>([
      '事项',
      '需求',
      '项目',
      '功能',
      '版本',
      '优化',
      '改进',
      '调整',
      '修改',
      '升级',
      '改版',
      '方案',
      '进展',
      '问题',
      '跟进',
      '推进',
      '相关',
      '以及',
      '或者',
      '如果',
      '处理',
      '开发',
      '上线',
      '调研',
      '竞品',
      '竞品调研',
      '评估',
      '确认',
      '排查',
      '修复',
      '后台',
      '前端',
      '后端',
      '客户端',
      '产品',
      '咨询师',
      '老师',
      '用户',
      '页面',
      '列表',
      '配置',
      '策略',
      '规则',
      '逻辑',
      '流程',
    ]);

    const genericStripRe =
      /(咨询师|倾听师|老师|用户|大师|后台|前台|前端|后端|客户端|服务端|产品|运营|教研|竞品调研|竞品|调研|需求|事项|功能|版本|优化|修改|增加|新增|调整|升级|改版|跟进|推进|排查|修复|处理|评估|确认|同步|方案|问题|相关|以及|或者)/g;

    const exactTerms: string[] = [];
    const coreTerms: string[] = [];
    const promptTerms: string[] = [];
    const excludeTerms: string[] = [];
    const contextTerms: string[] = [];

    const pushUnique = (arr: string[], val: string) => {
      const clean = val.trim();
      if (clean.length < 2) return;
      if (!arr.some((x) => x.toLowerCase() === clean.toLowerCase())) {
        arr.push(clean);
      }
    };

    const splitTokens = (text: string): string[] => {
      const raw = text.match(/[^\s/|,，。、:：;；()（）\[\]【】+＋&＆]+/g) ?? [];
      return raw
        .map((s) => s.replace(/^["'「『]+|["'」』]+$/g, '').trim())
        .filter((s) => s.length >= 2);
    };

    // 1. Exact topic name (strip leading 【5.7】-like prefixes)
    const strippedTitle = cleanName.replace(/^【[^】]{1,16}】\s*/, '').trim();
    if (strippedTitle.length >= 2) {
      pushUnique(exactTerms, strippedTitle);
    }

    // 2. Core tokens from topic name ONLY (never from parentName!)
    for (const tok of splitTokens(strippedTitle)) {
      if (!genericWords.has(tok)) {
        pushUnique(coreTerms, tok);
      }
      // For compound Chinese phrases like "咨询师派单" or "后台修改服务时长", strip generic prefixes/suffixes
      if (/^[\u4e00-\u9fa5]{3,}$/.test(tok)) {
        const residualParts = tok
          .replace(genericStripRe, ' ')
          .split(/\s+/)
          .map((x) => x.trim())
          .filter((x) => x.length >= 2 && !genericWords.has(x));
        for (const rp of residualParts) {
          pushUnique(coreTerms, rp);
        }
      }
    }

    // Fallback if title consisted solely of generic words
    if (coreTerms.length === 0 && strippedTitle.length >= 2) {
      pushUnique(coreTerms, strippedTitle);
    }

    // 3. Scan prompt positive & exclude terms
    if (cleanPrompt) {
      const excludeMatches =
        cleanPrompt.match(/(?:排除|不要|忽略|剔除)([^\s,，。;；、]{2,16})/g) ?? [];
      for (const em of excludeMatches) {
        const body = em.replace(/^(?:排除|不要|忽略|剔除)/, '').trim();
        if (body.length >= 2) pushUnique(excludeTerms, body);
      }
      for (const tok of splitTokens(cleanPrompt)) {
        if (/^(?:排除|不要|忽略|剔除|只看|重点|关注)/.test(tok)) continue;
        if (!genericWords.has(tok) && tok.length <= 16) {
          pushUnique(promptTerms, tok);
        }
      }
    }

    // 4. Parent context terms (bonus scoring only, NEVER trigger match alone)
    if (parentName.trim()) {
      for (const tok of splitTokens(parentName)) {
        pushUnique(contextTerms, tok);
      }
      const vers = parentName.match(/[vV]\d+(?:\.\d+)?/g) ?? [];
      for (const v of vers) {
        pushUnique(contextTerms, v);
      }
    }

    return {
      exactTerms: exactTerms.slice(0, 4),
      coreTerms: coreTerms.slice(0, 8),
      promptTerms: promptTerms.slice(0, 6),
      excludeTerms: excludeTerms.slice(0, 6),
      contextTerms: contextTerms.slice(0, 6),
    };
  }

  async scanTopicTodosOnly(dto: StartTopicScanDto): Promise<TopicScanJobDto> {
    const cleanName = dto.name.trim();
    if (!cleanName) {
      throw new BadRequestException('事项标题不能为空');
    }
    const cleanPrompt = (dto.scanPrompt ?? '').trim();
    const rerollCount = dto.rerollCount ?? 0;

    const [todoRows, topicRows] = await Promise.all([
      this.db
        .select()
        .from(radarItem)
        .where(and(eq(radarItem.section, 'todo'), eq(radarItem.done, false)))
        .orderBy(desc(radarItem.createdAt))
        .limit(120),
      this.db.select({ id: radarTopic.id, name: radarTopic.name }).from(radarTopic).limit(200),
    ]);

    const topicNameMap = new Map<string, string>(topicRows.map((r) => [r.id, r.name]));
    const todoDtos = todoRows.map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      subTag: r.subTag,
      dueDate: r.dueDate,
      prepare: r.prepare,
      askWho: r.askWho,
      topicId: r.topicId ?? null,
      topicName: r.topicId ? topicNameMap.get(r.topicId) ?? '' : '',
    }));

    const profile = this.extractTopicMatchProfile(cleanName, dto.parentName ?? '', cleanPrompt);
    const keywords = Array.from(
      new Set([...profile.exactTerms, ...profile.coreTerms, ...profile.promptTerms]),
    ).slice(0, 10);
    const warnings: string[] = [];

    let engine = 'cloud-rule';
    let suggestedSummary = '';
    let suggestedStatus: 'active' | 'blocked' | 'on_hold' = 'active';
    let suggestedLeadOwner = '';
    let suggestedContacts: TopicContact[] = [];
    const matchedTodos: TopicScanMatchedTodo[] = [];

    const storedLlm = await this.getStoredLlmConfig();
    const endpoint = this.normalizeChatCompletionsUrl(storedLlm.apiBase);
    if (storedLlm.apiKey && endpoint && /^https?:\/\//i.test(endpoint) && storedLlm.model) {
      const promptPayload = {
        topic_name: cleanName,
        parent_name: dto.parentName ?? '',
        category: dto.category ?? '版本迭代',
        scan_prompt: cleanPrompt,
        reroll_count: rerollCount,
        todos: todoDtos.map((t) => ({
          todo_id: t.id,
          title: t.title,
          category: t.category,
          sub_tag: t.subTag,
          due_date: t.dueDate,
          prepare: t.prepare,
          ask_who: t.askWho,
          current_topic: t.topicName,
        })),
      };
      const llmPrompt =
        '你是工作看板整理助手。请根据目标事项标题 topic_name 和用户扫描要求 scan_prompt，从已有待办列表 todos 中挑出真正属于该具体事项的待办，禁止使用任何 Emoji。\n' +
        '严格相关性：如果存在 parent_name（例如父版本是「产品 V5.7」、当前子需求是「咨询师派单」），必须只挑选与当前具体子需求 topic_name 直接相关的待办，严禁把同版本下的其他无关需求待办混进来。\n' +
        '可读性排版规范：suggested_summary 禁止写成一大坨长段，包含多个要点时必须使用短句子，并用 \\n 换行配合「- 要点」列表分段呈现（每行 25-35 字内）。\n' +
        '状态约束：suggested_status 仅可填 active、blocked 或 on_hold，禁止将事项建议为已完结（done），已完结只能由用户手动修改。\n' +
        '仅输出合法 JSON：{"suggested_summary":"简短句子或分段列表概括待办现状","suggested_status":"active|blocked|on_hold","suggested_lead_owner":"","suggested_contacts":[{"role":"前端|后端|教研|UI|产品|投放|其他","name":"姓名"}],"matched_todos":[{"todo_id":"必须来自输入","reason":"关联原因"}]}\n' +
        (rerollCount > 0
          ? `这是第 ${rerollCount} 次重新提炼（重 Roll），请换更贴合用户要求的角度筛选。\n`
          : '') +
        `输入数据：\n${JSON.stringify(promptPayload)}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(8000, storedLlm.timeoutSec * 1000));
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${storedLlm.apiKey}`,
            'User-Agent': 'OffworkRadar/1.0',
          },
          body: JSON.stringify({
            model: storedLlm.model,
            messages: [{ role: 'user', content: llmPrompt }],
            temperature: rerollCount > 0 ? 0.35 : 0.15,
          }),
          signal: controller.signal,
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            choices?: Array<{ message?: { content?: unknown } }>;
          };
          const content =
            typeof data.choices?.[0]?.message?.content === 'string'
              ? data.choices[0].message.content
              : '';
          const match = content.match(/\{[\s\S]*\}/);
          if (match) {
            const parsed = JSON.parse(match[0]) as Record<string, unknown>;
            engine = `cloud-llm:${storedLlm.model}`;
            if (typeof parsed.suggested_summary === 'string') {
              suggestedSummary = parsed.suggested_summary.trim();
            }
            if (parsed.suggested_status === 'blocked' || parsed.suggested_status === 'on_hold') {
              suggestedStatus = parsed.suggested_status;
            }
            if (typeof parsed.suggested_lead_owner === 'string') {
              suggestedLeadOwner = parsed.suggested_lead_owner.trim();
            }
            if (Array.isArray(parsed.suggested_contacts)) {
              suggestedContacts = this.sanitizeTopicContacts(
                parsed.suggested_contacts as TopicContact[],
              );
            }
            const byId = new Map(todoDtos.map((t) => [t.id, t]));
            if (Array.isArray(parsed.matched_todos)) {
              const seenIds = new Set<string>();
              for (const mt of parsed.matched_todos) {
                if (!mt || typeof mt !== 'object') continue;
                const r = mt as Record<string, unknown>;
                const tid = typeof r.todo_id === 'string' ? r.todo_id.trim() : '';
                const todoObj = byId.get(tid);
                if (!todoObj || seenIds.has(tid)) continue;
                seenIds.add(tid);
                matchedTodos.push({
                  todoId: todoObj.id,
                  title: todoObj.title,
                  category: todoObj.category,
                  dueDate: todoObj.dueDate,
                  currentTopicId: todoObj.topicId,
                  currentTopicName: todoObj.topicName,
                  reason:
                    typeof r.reason === 'string' && r.reason.trim()
                      ? r.reason.trim()
                      : '云端大模型语义匹配',
                });
              }
            }
          }
        }
      } catch (err) {
        this.logger.warn(`Cloud todos-only LLM fallback to rule: ${String(err).slice(0, 120)}`);
      } finally {
        clearTimeout(timer);
      }
    }

    if (engine === 'cloud-rule') {
      warnings.push(
        '当前使用云端关键词精确匹配（未扫描飞书，且云端「模型设置」暂未配置 API Key）；点击蓝色「扫描飞书与待办」将调用本机大模型并同步扫描飞书聊天。',
      );
      const scored: Array<{ score: number; item: TopicScanMatchedTodo }> = [];
      for (const td of todoDtos) {
        const titleHay = `${td.title} ${td.subTag}`.toLowerCase();
        const fullHay = `${td.title} ${td.subTag} ${td.prepare} ${td.askWho}`.toLowerCase();

        // Filter out user-excluded terms
        if (
          profile.excludeTerms.length > 0 &&
          profile.excludeTerms.some((ex) => fullHay.includes(ex.toLowerCase()))
        ) {
          continue;
        }

        let score = 0;
        const hitReasons: string[] = [];

        for (const term of profile.exactTerms) {
          const low = term.toLowerCase();
          if (titleHay.includes(low)) {
            score += 12;
            hitReasons.push(term);
          } else if (fullHay.includes(low)) {
            score += 8;
            hitReasons.push(term);
          }
        }

        for (const term of profile.coreTerms) {
          if (hitReasons.includes(term)) continue;
          const low = term.toLowerCase();
          if (titleHay.includes(low)) {
            score += 6;
            hitReasons.push(term);
          } else if (fullHay.includes(low)) {
            score += 4;
            hitReasons.push(term);
          }
        }

        for (const term of profile.promptTerms) {
          if (hitReasons.includes(term)) continue;
          const low = term.toLowerCase();
          if (fullHay.includes(low)) {
            score += 3;
            hitReasons.push(term);
          }
        }

        // Only award parent-context bonus when core/title/prompt already matched
        if (score >= 4) {
          if (profile.contextTerms.some((ct) => fullHay.includes(ct.toLowerCase()))) {
            score += 1;
          }
          scored.push({
            score,
            item: {
              todoId: td.id,
              title: td.title,
              category: td.category,
              dueDate: td.dueDate,
              currentTopicId: td.topicId,
              currentTopicName: td.topicName,
              reason: `精准命中核心词：${hitReasons.slice(0, 3).join('、')}`,
            },
          });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      for (const s of scored.slice(0, 20)) {
        matchedTodos.push(s.item);
      }
      if (matchedTodos.length > 0 && !suggestedSummary) {
        suggestedSummary = `已从当前看板精准识别出 ${matchedTodos.length} 项关联待办待跟进。`;
      }
    } else {
      warnings.push(
        '本次使用云端仅待办模式（未扫描飞书聊天）；若需一并抓取飞书进展，请点击蓝色「扫描飞书与待办」。',
      );
    }

    const nowIso = new Date().toISOString();
    const preview: TopicScanPreviewDto = {
      cacheKey: '',
      engine,
      keywords,
      feishuScannedCount: 0,
      feishuChatCount: 0,
      todosScannedCount: todoDtos.length,
      suggestedSummary,
      suggestedStatus,
      suggestedLeadOwner,
      suggestedContacts,
      proposedLogs: [],
      matchedTodos: matchedTodos.slice(0, 25),
      newTodos: [],
      warnings,
    };

    const job: TopicScanJobDto = {
      requestId: `tscan_todos_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      status: 'done',
      mode: 'todos_only',
      topicId: dto.topicId ?? null,
      name: cleanName,
      category: (dto.category ?? '版本迭代').trim() || '版本迭代',
      parentId: dto.parentId ?? null,
      parentName: (dto.parentName ?? '').trim(),
      scanPrompt: cleanPrompt,
      lookbackDays: dto.lookbackDays ?? 14,
      reuseCacheKey: '',
      rerollCount,
      requestedAt: nowIso,
      startedAt: nowIso,
      finishedAt: nowIso,
      message: `已完成待办扫描：共匹配 ${preview.matchedTodos.length} 项看板待办`,
      result: preview,
    };
    return job;
  }

  async applyTopicScan(dto: ApplyTopicScanDto): Promise<ApplyTopicScanResponse> {
    const cleanName = dto.name.trim();
    if (!cleanName) {
      throw new BadRequestException('事项名称不能为空');
    }

    let targetTopic: TopicDto;
    let createdTopic = false;

    if (dto.topicId) {
      const existingRows = await this.db
        .select()
        .from(radarTopic)
        .where(eq(radarTopic.id, dto.topicId))
        .limit(1);
      if (!existingRows[0]) {
        throw new NotFoundException('目标事项不存在');
      }
      if (dto.applyMeta) {
        targetTopic = await this.updateTopic(dto.topicId, {
          name: cleanName,
          category: dto.category,
          status: dto.status,
          summary: dto.summary,
          leadOwner: dto.leadOwner,
          contacts: dto.contacts,
        });
      } else {
        const [logs, pinStore, topicParents] = await Promise.all([
          this.getTopicLogs(dto.topicId),
          this.getPinnedStore(),
          this.getTopicParentsStore(),
        ]);
        targetTopic = this.toTopicDto(
          existingRows[0],
          logs,
          pinStore.topicIds.includes(dto.topicId),
          topicParents[dto.topicId] ?? null,
        );
      }
    } else {
      targetTopic = await this.createTopic({
        name: cleanName,
        category: (dto.category ?? '版本迭代').trim() || '版本迭代',
        parentId: dto.parentId ?? null,
        status: dto.applyMeta ? (dto.status ?? 'active') : 'active',
        summary: dto.applyMeta ? (dto.summary ?? '') : '',
        leadOwner: dto.applyMeta ? (dto.leadOwner ?? '') : '',
        contacts: dto.applyMeta ? (dto.contacts ?? []) : [],
      });
      createdTopic = true;
    }

    let logsAdded = 0;
    let maxLogDate = '';
    const todayStr = this.getTodayCnDate();
    for (let idx = 0; idx < dto.logs.length; idx += 1) {
      const lg = dto.logs[idx];
      const content = lg.content.trim();
      if (!content) continue;
      const logDate = lg.logDate.trim() || todayStr;
      const rand = Math.random().toString(36).slice(2, 7);
      const logKey = `tl_aiscan_${Date.now()}_${idx}_${rand}`;
      await this.db.insert(radarTopicLog).values({
        logKey,
        topicId: targetTopic.id,
        logDate,
        content,
        sourceType: 'feishu',
        sourceLabel: (lg.sourceLabel ?? 'AI定向扫描').trim() || 'AI定向扫描',
        sourceUrl: (lg.sourceUrl ?? '').trim(),
        sourceContext: (lg.sourceContext ?? '').trim(),
        sourceImages: '[]',
      });
      logsAdded += 1;
      if (logDate > maxLogDate) maxLogDate = logDate;
    }
    if (maxLogDate) {
      await this.bumpTopicActivityDate(targetTopic.id, maxLogDate);
    }

    let todosLinked = 0;
    const uniqueTodoIds = Array.from(new Set(dto.linkTodoIds.filter((x) => x && x.trim())));
    if (uniqueTodoIds.length > 0) {
      const uuidChunks = uniqueTodoIds.map((tid) => sql`${tid}::uuid`);
      const idListSql = sql.join(uuidChunks, sql`, `);
      const updatedRows = await this.db
        .update(radarItem)
        .set({ topicId: targetTopic.id, updatedAt: new Date() })
        .where(sql`${radarItem.id} IN (${idListSql})`)
        .returning({ id: radarItem.id });
      todosLinked = updatedRows.length;
    }

    let todosCreated = 0;
    for (let idx = 0; idx < dto.newTodos.length; idx += 1) {
      const nt = dto.newTodos[idx];
      const title = nt.title.trim();
      if (!title) continue;
      const rand = Math.random().toString(36).slice(2, 7);
      await this.db.insert(radarItem).values({
        itemKey: `aiscan_${Date.now()}_${idx}_${rand}`,
        section: 'todo',
        title,
        category: (nt.category ?? targetTopic.category ?? '版本迭代').trim() || '版本迭代',
        subTag: (nt.subTag ?? targetTopic.name.slice(0, 24)).trim() || '常规',
        priority: nt.priority ?? 'medium',
        dueDate: (nt.dueDate ?? '待定').trim() || '待定',
        prepare: (nt.prepare ?? '').trim(),
        askWho: (nt.askWho ?? '').trim(),
        isSelfPromise: false,
        sourceLabel: (nt.sourceLabel ?? 'AI事项扫描').trim() || 'AI事项扫描',
        sourceUrl: (nt.sourceUrl ?? '').trim(),
        sourceContext: (nt.sourceContext ?? '').trim(),
        sourceImages: '[]',
        topicId: targetTopic.id,
        done: false,
        onHold: false,
        createdDate: todayStr,
      });
      todosCreated += 1;
    }

    const [freshRows, freshLogs, pinStore, topicParents] = await Promise.all([
      this.db.select().from(radarTopic).where(eq(radarTopic.id, targetTopic.id)).limit(1),
      this.getTopicLogs(targetTopic.id),
      this.getPinnedStore(),
      this.getTopicParentsStore(),
    ]);
    const finalTopic = freshRows[0]
      ? this.toTopicDto(
          freshRows[0],
          freshLogs,
          pinStore.topicIds.includes(targetTopic.id),
          topicParents[targetTopic.id] ?? null,
        )
      : targetTopic;

    this.logger.log(
      `Applied topic AI scan to ${finalTopic.id} (created=${createdTopic}, logs=${logsAdded}, linked=${todosLinked}, newTodos=${todosCreated})`,
    );
    return {
      topic: finalTopic,
      createdTopic,
      logsAdded,
      todosLinked,
      todosCreated,
    };
  }

  private sanitizeAssistantFeishuResult(raw: unknown): AssistantFeishuSearchResultDto | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const queries = Array.isArray(obj.queries)
      ? obj.queries
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 60))
          .slice(0, 8)
      : [];
    const warnings = Array.isArray(obj.warnings)
      ? obj.warnings
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 200))
          .slice(0, 10)
      : [];
    const messages: AssistantFeishuMessageBrief[] = [];
    if (Array.isArray(obj.messages)) {
      for (const item of obj.messages) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const content = typeof r.content === 'string' ? r.content.trim().slice(0, 500) : '';
        if (!content) continue;
        messages.push({
          chatName: typeof r.chatName === 'string' ? r.chatName.trim().slice(0, 120) : '飞书会话',
          sender: typeof r.sender === 'string' ? r.sender.trim().slice(0, 60) : '同事',
          time: typeof r.time === 'string' ? r.time.trim().slice(0, 40) : '',
          content,
          sourceUrl: typeof r.sourceUrl === 'string' ? r.sourceUrl.trim().slice(0, 800) : '',
        });
        if (messages.length >= 90) break;
      }
    }
    const docs: AssistantFeishuDocBrief[] = [];
    if (Array.isArray(obj.docs)) {
      for (const item of obj.docs) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const url = typeof r.url === 'string' ? r.url.trim().slice(0, 800) : '';
        if (!url) continue;
        docs.push({
          title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 160) : url,
          url,
        });
        if (docs.length >= 10) break;
      }
    }
    return {
      queries,
      personName: typeof obj.personName === 'string' ? obj.personName.trim().slice(0, 80) : '',
      chatName: typeof obj.chatName === 'string' ? obj.chatName.trim().slice(0, 120) : '',
      lookbackDays:
        typeof obj.lookbackDays === 'number' && Number.isFinite(obj.lookbackDays)
          ? Math.max(1, Math.min(60, Math.round(obj.lookbackDays)))
          : 7,
      messageCount:
        typeof obj.messageCount === 'number' && Number.isFinite(obj.messageCount)
          ? Math.max(0, Math.round(obj.messageCount))
          : messages.length,
      chatCount:
        typeof obj.chatCount === 'number' && Number.isFinite(obj.chatCount)
          ? Math.max(0, Math.round(obj.chatCount))
          : 0,
      messages,
      docs,
      warnings,
    };
  }

  private parseAssistantFeishuJob(rawJson: string): AssistantFeishuSearchJobDto {
    const empty: AssistantFeishuSearchJobDto = {
      requestId: '',
      status: 'idle',
      queries: [],
      personName: '',
      chatName: '',
      lookbackDays: 7,
      requestedAt: '',
      startedAt: '',
      finishedAt: '',
      message: '',
      result: null,
    };
    if (!rawJson) return empty;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
      const obj = parsed as Record<string, unknown>;
      const rawStatus = typeof obj.status === 'string' ? obj.status : 'idle';
      return {
        requestId: typeof obj.requestId === 'string' ? obj.requestId : '',
        status: isTopicScanStatus(rawStatus) ? rawStatus : 'idle',
        queries: Array.isArray(obj.queries)
          ? obj.queries
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim().slice(0, 60))
              .slice(0, 5)
          : [],
        personName: typeof obj.personName === 'string' ? obj.personName : '',
        chatName: typeof obj.chatName === 'string' ? obj.chatName : '',
        lookbackDays:
          typeof obj.lookbackDays === 'number' && Number.isFinite(obj.lookbackDays)
            ? Math.max(1, Math.min(60, Math.round(obj.lookbackDays)))
            : 7,
        requestedAt: typeof obj.requestedAt === 'string' ? obj.requestedAt : '',
        startedAt: typeof obj.startedAt === 'string' ? obj.startedAt : '',
        finishedAt: typeof obj.finishedAt === 'string' ? obj.finishedAt : '',
        message: typeof obj.message === 'string' ? obj.message : '',
        result: this.sanitizeAssistantFeishuResult(obj.result),
      };
    } catch {
      return empty;
    }
  }

  private async saveAssistantFeishuJob(
    job: AssistantFeishuSearchJobDto,
  ): Promise<AssistantFeishuSearchJobDto> {
    const serialized = JSON.stringify(job);
    const tsDisplay = job.finishedAt || job.startedAt || job.requestedAt;
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: ASSISTANT_FEISHU_META_KEY,
        lastRunDisplay: tsDisplay,
        windowLabel: job.status,
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          lastRunDisplay: tsDisplay,
          windowLabel: job.status,
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });
    return job;
  }

  async getAssistantFeishuSearchStatus(): Promise<AssistantFeishuSearchJobDto> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, ASSISTANT_FEISHU_META_KEY))
      .limit(1);
    if (!rows[0]) return this.parseAssistantFeishuJob('');
    const job = this.parseAssistantFeishuJob(rows[0].coreGroupsJson);
    const nowMs = Date.now();
    if (job.status === 'running' && job.startedAt) {
      const elapsed = nowMs - new Date(job.startedAt).getTime();
      if (Number.isFinite(elapsed) && elapsed > SYNC_RUNNING_STALE_MS) {
        return this.saveAssistantFeishuJob({
          ...job,
          status: 'error',
          finishedAt: new Date(nowMs).toISOString(),
          message: '飞书定向检索超时（超过 4 分钟未响应）',
        });
      }
    }
    if (job.status === 'pending' && job.requestedAt) {
      const elapsed = nowMs - new Date(job.requestedAt).getTime();
      if (Number.isFinite(elapsed) && elapsed > SYNC_PENDING_STALE_MS * 2) {
        return this.saveAssistantFeishuJob({
          ...job,
          status: 'error',
          finishedAt: new Date(nowMs).toISOString(),
          message: '电脑端同步守护进程未响应（请确认公司电脑在线且后台进程已启动）',
        });
      }
    }
    return job;
  }

  async startAssistantFeishuSearch(
    dto: StartAssistantFeishuSearchDto,
  ): Promise<AssistantFeishuSearchJobDto> {
    const queries = Array.isArray(dto.queries)
      ? dto.queries
          .map((q) => q.trim().slice(0, 60))
          .filter((q) => q.length > 0)
          .slice(0, 5)
      : [];
    const personName = (dto.personName ?? '').trim().slice(0, 80);
    const chatName = (dto.chatName ?? '').trim().slice(0, 120);
    if (queries.length === 0 && !personName && !chatName) {
      throw new BadRequestException('请至少提供检索关键词、联系人或群名称');
    }

    const nowMs = Date.now();
    const job: AssistantFeishuSearchJobDto = {
      requestId: `afeishu_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      status: 'pending',
      queries,
      personName,
      chatName,
      lookbackDays: dto.lookbackDays ?? 7,
      requestedAt: new Date(nowMs).toISOString(),
      startedAt: '',
      finishedAt: '',
      message: '已下发飞书检索请求，等待电脑端搜索近期聊天记录...',
      result: null,
    };
    await this.saveAssistantFeishuJob(job);
    this.logger.log(
      `Queued assistant Feishu search ${job.requestId} (person=${personName}, chat=${chatName}, queries=${queries.join(',')})`,
    );
    return job;
  }

  private sanitizeAssistantTopicStatus(raw: unknown): AssistantAllowedTopicStatus | undefined {
    if (raw === 'blocked' || raw === 'on_hold' || raw === 'active') return raw;
    if (raw === 'done') return 'active';
    return undefined;
  }

  private sanitizeAssistantFeishuAction(raw: unknown): AssistantFeishuAction | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const fa = raw as Record<string, unknown>;
    if (fa.type === 'full_sync') {
      return {
        type: 'full_sync',
        reason:
          typeof fa.reason === 'string' && fa.reason.trim()
            ? fa.reason.trim().slice(0, 200)
            : '同步最新飞书消息并刷新看板',
      };
    }
    if (fa.type === 'search_feishu') {
      const queries = Array.isArray(fa.queries)
        ? fa.queries
            .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
            .map((q) => q.trim().slice(0, 60))
            .slice(0, 5)
        : [];
      const rawPerson =
        typeof fa.personName === 'string'
          ? fa.personName
          : typeof fa.person_name === 'string'
            ? fa.person_name
            : '';
      const rawChat =
        typeof fa.chatName === 'string'
          ? fa.chatName
          : typeof fa.chat_name === 'string'
            ? fa.chat_name
            : '';
      const personName = rawPerson.trim().slice(0, 80);
      const chatName = rawChat.trim().slice(0, 120);
      if (queries.length > 0 || personName || chatName) {
        const rawDaysVal =
          typeof fa.lookbackDays === 'number' ? fa.lookbackDays : fa.lookback_days;
        const lookbackDays =
          typeof rawDaysVal === 'number' && Number.isFinite(rawDaysVal)
            ? Math.max(1, Math.min(60, Math.round(rawDaysVal)))
            : 7;
        return {
          type: 'search_feishu',
          queries,
          personName: personName || undefined,
          chatName: chatName || undefined,
          lookbackDays,
          reason:
            typeof fa.reason === 'string' && fa.reason.trim()
              ? fa.reason.trim().slice(0, 200)
              : '检索近期飞书沟通记录',
        };
      }
    }
    return null;
  }

  private sanitizeAssistantOperationFromJob(
    entry: unknown,
    idx: number,
  ): AssistantOperation | null {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const r = entry as Record<string, unknown>;
    const rawType = typeof r.type === 'string' ? r.type.trim() : '';
    if (
      rawType !== 'create_item' &&
      rawType !== 'update_item' &&
      rawType !== 'create_topic' &&
      rawType !== 'update_topic' &&
      rawType !== 'add_topic_log'
    ) {
      return null;
    }
    const opType: AssistantOperationType = rawType;
    const opId =
      typeof r.opId === 'string' && r.opId.trim()
        ? r.opId.trim().slice(0, 64)
        : `op_${Date.now()}_${idx}`;
    const summary =
      typeof r.summary === 'string' && r.summary.trim()
        ? r.summary.trim().slice(0, 260)
        : '看板变更';
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const cleanUuid = (val: unknown): string | undefined => {
      if (typeof val !== 'string') return undefined;
      const trimmed = val.trim();
      return uuidRe.test(trimmed) ? trimmed : undefined;
    };

    const op: AssistantOperation = { opId, type: opType, summary };
    if (opType === 'create_item') {
      const title = typeof r.title === 'string' ? r.title.trim().slice(0, 500) : '';
      if (!title) return null;
      op.section =
        typeof r.section === 'string' && isRadarSection(r.section) ? r.section : 'todo';
      op.title = title;
      op.category =
        typeof r.category === 'string' && r.category.trim()
          ? r.category.trim().slice(0, 64)
          : '版本迭代';
      op.subTag =
        typeof r.subTag === 'string' && r.subTag.trim() ? r.subTag.trim().slice(0, 64) : '常规';
      op.priority =
        typeof r.priority === 'string' && isRadarPriority(r.priority) ? r.priority : 'medium';
      op.dueDate =
        typeof r.dueDate === 'string' && r.dueDate.trim() ? r.dueDate.trim().slice(0, 32) : '待定';
      op.prepare = typeof r.prepare === 'string' ? r.prepare.trim().slice(0, 500) : '';
      op.askWho = typeof r.askWho === 'string' ? r.askWho.trim().slice(0, 200) : '';
      op.topicId = cleanUuid(r.topicId) ?? null;
      if (typeof r.topicRefName === 'string' && r.topicRefName.trim()) {
        op.topicRefName = r.topicRefName.trim().slice(0, 120);
      }
      op.sourceLabel =
        typeof r.sourceLabel === 'string' && r.sourceLabel.trim()
          ? r.sourceLabel.trim().slice(0, 120)
          : 'AI工作台';
      op.sourceUrl = typeof r.sourceUrl === 'string' ? r.sourceUrl.trim().slice(0, 1000) : '';
      op.sourceContext =
        typeof r.sourceContext === 'string' ? r.sourceContext.trim().slice(0, 1800) : '';
      return op;
    }
    if (opType === 'update_item') {
      const itemId = cleanUuid(r.itemId);
      if (!itemId) return null;
      op.itemId = itemId;
      if (typeof r.title === 'string' && r.title.trim()) op.title = r.title.trim().slice(0, 500);
      if (typeof r.category === 'string' && r.category.trim()) {
        op.category = r.category.trim().slice(0, 64);
      }
      if (typeof r.subTag === 'string' && r.subTag.trim()) op.subTag = r.subTag.trim().slice(0, 64);
      if (typeof r.priority === 'string' && isRadarPriority(r.priority)) op.priority = r.priority;
      if (typeof r.dueDate === 'string' && r.dueDate.trim()) {
        op.dueDate = r.dueDate.trim().slice(0, 32);
      }
      if (typeof r.prepare === 'string') op.prepare = r.prepare.trim().slice(0, 500);
      if (typeof r.askWho === 'string') op.askWho = r.askWho.trim().slice(0, 200);
      const validTopicId = cleanUuid(r.topicId);
      if (validTopicId) op.topicId = validTopicId;
      else if (r.topicId === null) op.topicId = null;
      if (typeof r.topicRefName === 'string' && r.topicRefName.trim()) {
        op.topicRefName = r.topicRefName.trim().slice(0, 120);
      }
      if (typeof r.onHold === 'boolean') op.onHold = r.onHold;
      if (typeof r.done === 'boolean') op.done = r.done;
      if (typeof r.pinned === 'boolean') op.pinned = r.pinned;
      return op;
    }
    if (opType === 'create_topic') {
      const name = typeof r.name === 'string' ? r.name.trim().slice(0, 120) : '';
      if (!name) return null;
      op.name = name;
      op.category =
        typeof r.category === 'string' && r.category.trim()
          ? r.category.trim().slice(0, 64)
          : '版本迭代';
      op.parentId = cleanUuid(r.parentId) ?? null;
      if (typeof r.parentRefName === 'string' && r.parentRefName.trim()) {
        op.parentRefName = r.parentRefName.trim().slice(0, 120);
      }
      op.status = this.sanitizeAssistantTopicStatus(r.status) ?? 'active';
      op.topicSummary =
        typeof r.topicSummary === 'string' ? r.topicSummary.trim().slice(0, 1000) : '';
      op.leadOwner = typeof r.leadOwner === 'string' ? r.leadOwner.trim().slice(0, 120) : '';
      op.contacts = Array.isArray(r.contacts)
        ? this.sanitizeTopicContacts(r.contacts as TopicContact[])
        : [];
      return op;
    }
    if (opType === 'update_topic') {
      const topicTargetId = cleanUuid(r.topicTargetId);
      if (!topicTargetId) return null;
      op.topicTargetId = topicTargetId;
      if (typeof r.name === 'string' && r.name.trim()) op.name = r.name.trim().slice(0, 120);
      if (typeof r.category === 'string' && r.category.trim()) {
        op.category = r.category.trim().slice(0, 64);
      }
      const validParentId = cleanUuid(r.parentId);
      if (validParentId) op.parentId = validParentId;
      else if (r.parentId === null) op.parentId = null;
      if (typeof r.parentRefName === 'string' && r.parentRefName.trim()) {
        op.parentRefName = r.parentRefName.trim().slice(0, 120);
      }
      const safeStatus = this.sanitizeAssistantTopicStatus(r.status);
      if (safeStatus && r.status !== 'done') op.status = safeStatus;
      if (typeof r.topicSummary === 'string') {
        op.topicSummary = r.topicSummary.trim().slice(0, 1000);
      }
      if (typeof r.leadOwner === 'string') op.leadOwner = r.leadOwner.trim().slice(0, 120);
      if (Array.isArray(r.contacts)) {
        op.contacts = this.sanitizeTopicContacts(r.contacts as TopicContact[]);
      }
      return op;
    }
    const contentText = typeof r.content === 'string' ? r.content.trim().slice(0, 2000) : '';
    const validTopicId = cleanUuid(r.topicId);
    const topicRefName =
      typeof r.topicRefName === 'string' ? r.topicRefName.trim().slice(0, 120) : '';
    if (!contentText || (!validTopicId && !topicRefName)) return null;
    op.topicId = validTopicId;
    if (topicRefName) op.topicRefName = topicRefName;
    const rawDate = typeof r.logDate === 'string' ? r.logDate.trim() : '';
    op.logDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : this.getTodayCnDate();
    op.content = contentText;
    op.sourceLabel =
      typeof r.sourceLabel === 'string' && r.sourceLabel.trim()
        ? r.sourceLabel.trim().slice(0, 120)
        : 'AI工作台';
    op.sourceUrl = typeof r.sourceUrl === 'string' ? r.sourceUrl.trim().slice(0, 1000) : '';
    return op;
  }

  private sanitizeAssistantPlanResult(raw: unknown): AssistantPlanResponse | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const operations: AssistantOperation[] = [];
    if (Array.isArray(obj.operations)) {
      for (let i = 0; i < obj.operations.length && operations.length < 30; i += 1) {
        const sanitized = this.sanitizeAssistantOperationFromJob(obj.operations[i], i);
        if (sanitized) operations.push(sanitized);
      }
    }
    const warnings = Array.isArray(obj.warnings)
      ? obj.warnings
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 240))
          .slice(0, 15)
      : [];
    const reply =
      typeof obj.reply === 'string' && obj.reply.trim()
        ? obj.reply.trim().slice(0, 3000)
        : operations.length > 0
          ? `已为你整理 ${operations.length} 项待确认变更，请勾选核对后执行。`
          : '已完成分析。';
    return {
      reply,
      engine: typeof obj.engine === 'string' ? obj.engine.trim().slice(0, 80) : 'local',
      feishuAction: this.sanitizeAssistantFeishuAction(obj.feishuAction),
      operations,
      warnings,
    };
  }

  private parseAssistantPlanJob(rawJson: string): AssistantPlanJobDto {
    const empty: AssistantPlanJobDto = {
      requestId: '',
      status: 'idle',
      userMessage: '',
      history: [],
      feishuContext: null,
      requestedAt: '',
      startedAt: '',
      finishedAt: '',
      message: '',
      result: null,
    };
    if (!rawJson) return empty;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
      const obj = parsed as Record<string, unknown>;
      const rawStatus = typeof obj.status === 'string' ? obj.status : 'idle';
      const history: AssistantChatMessage[] = [];
      if (Array.isArray(obj.history)) {
        for (const h of obj.history.slice(-8)) {
          if (!h || typeof h !== 'object') continue;
          const ho = h as Record<string, unknown>;
          const content = typeof ho.content === 'string' ? ho.content.trim().slice(0, 800) : '';
          if (!content) continue;
          history.push({
            role: ho.role === 'assistant' ? 'assistant' : 'user',
            content,
          });
        }
      }
      return {
        requestId: typeof obj.requestId === 'string' ? obj.requestId : '',
        status: isTopicScanStatus(rawStatus) ? rawStatus : 'idle',
        userMessage: typeof obj.userMessage === 'string' ? obj.userMessage.slice(0, 2000) : '',
        history,
        feishuContext: this.sanitizeAssistantFeishuResult(obj.feishuContext),
        requestedAt: typeof obj.requestedAt === 'string' ? obj.requestedAt : '',
        startedAt: typeof obj.startedAt === 'string' ? obj.startedAt : '',
        finishedAt: typeof obj.finishedAt === 'string' ? obj.finishedAt : '',
        message: typeof obj.message === 'string' ? obj.message : '',
        result: this.sanitizeAssistantPlanResult(obj.result),
      };
    } catch {
      return empty;
    }
  }

  private async saveAssistantPlanJob(job: AssistantPlanJobDto): Promise<AssistantPlanJobDto> {
    const serialized = JSON.stringify(job);
    const tsDisplay = job.finishedAt || job.startedAt || job.requestedAt;
    await this.db
      .insert(radarMeta)
      .values({
        metaKey: ASSISTANT_PLAN_JOB_META_KEY,
        lastRunDisplay: tsDisplay,
        windowLabel: job.status,
        coreGroupsJson: serialized,
      })
      .onConflictDoUpdate({
        target: radarMeta.metaKey,
        set: {
          lastRunDisplay: tsDisplay,
          windowLabel: job.status,
          coreGroupsJson: serialized,
          updatedAt: new Date(),
        },
      });
    return job;
  }

  private async queueLocalAssistantPlanJob(
    dto: AssistantPlanDto,
    initialMessage: string,
  ): Promise<AssistantPlanResponse> {
    const nowMs = Date.now();
    const requestId = `aplan_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
    const history: AssistantChatMessage[] = Array.isArray(dto.history)
      ? dto.history
          .slice(-8)
          .map((h) => ({
            role: h.role === 'assistant' ? ('assistant' as const) : ('user' as const),
            content: h.content.trim().slice(0, 800),
          }))
          .filter((h) => h.content.length > 0)
      : [];

    const job: AssistantPlanJobDto = {
      requestId,
      status: 'pending',
      userMessage: dto.message.trim().slice(0, 2000),
      history,
      feishuContext: dto.feishuContext ? this.sanitizeAssistantFeishuResult(dto.feishuContext) : null,
      requestedAt: new Date(nowMs).toISOString(),
      startedAt: '',
      finishedAt: '',
      message: initialMessage,
      result: null,
    };
    await this.saveAssistantPlanJob(job);
    this.logger.log(`Queued local assistant plan job ${requestId}`);
    return {
      reply: initialMessage,
      engine: 'local-pending',
      feishuAction: null,
      operations: [],
      warnings: [],
      localPlanJob: {
        requestId,
        status: 'pending',
        message: initialMessage,
      },
    };
  }

  async getAssistantPlanJobStatus(): Promise<AssistantPlanJobDto> {
    const rows: RadarMetaRow[] = await this.db
      .select()
      .from(radarMeta)
      .where(eq(radarMeta.metaKey, ASSISTANT_PLAN_JOB_META_KEY))
      .limit(1);
    if (!rows[0]) return this.parseAssistantPlanJob('');
    const job = this.parseAssistantPlanJob(rows[0].coreGroupsJson);
    const nowMs = Date.now();
    if (job.status === 'running' && job.startedAt) {
      const elapsed = nowMs - new Date(job.startedAt).getTime();
      if (Number.isFinite(elapsed) && elapsed > SYNC_RUNNING_STALE_MS) {
        return this.saveAssistantPlanJob({
          ...job,
          status: 'error',
          finishedAt: new Date(nowMs).toISOString(),
          message: '电脑端 AI 规划超时（超过 4 分钟未完成）',
        });
      }
    }
    if (job.status === 'pending' && job.requestedAt) {
      const elapsed = nowMs - new Date(job.requestedAt).getTime();
      if (Number.isFinite(elapsed) && elapsed > ASSISTANT_PLAN_PENDING_STALE_MS) {
        return this.saveAssistantPlanJob({
          ...job,
          status: 'error',
          finishedAt: new Date(nowMs).toISOString(),
          message:
            '电脑端同步守护进程暂未响应（请确认公司电脑在线且同步进程已运行，或点击下方「打开模型设置」在云端配置公网模型 API Key）',
        });
      }
    }
    return job;
  }

  async planAssistant(dto: AssistantPlanDto): Promise<AssistantPlanResponse> {
    const userMessage = dto.message.trim();
    if (!userMessage) {
      throw new BadRequestException('请输入工作台指令');
    }

    const storedLlm = await this.getStoredLlmConfig();
    const endpoint = this.normalizeChatCompletionsUrl(storedLlm.apiBase);
    if (!storedLlm.apiKey || !endpoint || !/^https?:\/\//i.test(endpoint) || !storedLlm.model) {
      return this.queueLocalAssistantPlanJob(
        dto,
        '云端暂未配置模型 API，已自动转交电脑端大模型处理...',
      );
    }

    const board = await this.getBoard();
    const formalTopics = board.topics.filter((t) => t.status !== 'suggested');
    const topicNameById = new Map<string, string>(formalTopics.map((t) => [t.id, t.name]));
    const validItemIds = new Set<string>([
      ...board.standup.map((s) => s.id),
      ...board.todos.map((t) => t.id),
    ]);
    const validTopicIds = new Set<string>(formalTopics.map((t) => t.id));

    const activeStandup = board.standup
      .filter((s) => !s.done)
      .slice(0, 35)
      .map((s) => ({
        id: s.id,
        title: s.title,
        category: s.category,
        subTag: s.subTag,
        priority: s.priority,
        dueDate: s.dueDate,
        askWho: s.askWho,
        prepare: s.prepare,
        topicId: s.topicId,
      }));

    const activeTodos = board.todos
      .filter((t) => !t.done)
      .slice(0, 120)
      .map((t) => ({
        id: t.id,
        title: t.title,
        category: t.category,
        subTag: t.subTag,
        priority: t.priority,
        dueDate: t.dueDate,
        askWho: t.askWho,
        prepare: t.prepare,
        onHold: Boolean(t.onHold),
        pinned: Boolean(t.pinned),
        topicId: t.topicId,
        topicName: t.topicId ? (topicNameById.get(t.topicId) ?? '') : '',
      }));

    const topicContext = formalTopics.map((t) => ({
      id: t.id,
      name: t.name,
      parentId: t.parentId,
      parentName: t.parentId ? (topicNameById.get(t.parentId) ?? '') : '',
      category: t.category,
      status: t.status,
      leadOwner: t.leadOwner,
      contacts: t.contacts,
      summary: t.summary.slice(0, 220),
      recentLogs: t.logs.slice(0, 3).map((lg) => ({
        logDate: lg.logDate,
        content: lg.content.slice(0, 180),
      })),
    }));

    const hasFeishuCtx = Boolean(dto.feishuContext);
    const contextPayload = {
      today: this.getTodayCnDate(),
      categories: board.categories,
      has_feishu_context: hasFeishuCtx,
      standup: activeStandup,
      todos: activeTodos,
      topics: topicContext,
      feishu_context: dto.feishuContext ?? null,
    };

    const systemPrompt =
      '你是用户的「早会与待办看板 AI 工作台助手」。你只能通过输出合法 JSON 来回答问题、触发飞书操作，或生成可供用户勾选确认的看板变更提案。\n' +
      '核心铁律：\n' +
      '1. 绝对禁止输出任何 Emoji；禁止输出 Markdown 代码块标记以外的多余文本，只返回一个完整合法 JSON 对象。\n' +
      '2. 回复与内容必须使用简体中文，语言精炼，多要点时用短句子配「- 要点」换行列表（每行 25-35 字内）。\n' +
      '3. 硬性安全护栏：\n' +
      '   - 禁止删除任何待办或事项；\n' +
      '   - 禁止将任何事项的 status 设为 "done"（已完结只能由用户手动切换；事项 status 仅允许 "active"|"blocked"|"on_hold"）；\n' +
      '   - 更新既有待办/事项时，item_id / topic_id 必须严格来自输入 standup / todos / topics 的真实 UUID，绝不可编造。\n' +
      '4. 飞书协同判断与去重规则：\n' +
      '   - 如果用户明确要求“同步飞书 / 拉取最新飞书全量消息”，令 feishu_action={"type":"full_sync","reason":"..."} 且 operations=[]。\n' +
      '   - 只要用户说“拉一下 / 拉取 / 搜一下 / 查一下 / 翻一下 / 看看”某个主题、某人或某群的相关信息（例如“拉一下某主题相关”“查最近7天我和某位同事聊了什么”“翻一下飞书里关于某事的讨论”），即使当前看板 standup / todos 里已有部分相关条目，只要 has_feishu_context 为 false，就必须先令 feishu_action={"type":"search_feishu","queries":["核心业务词"],"person_name":"人名或空","chat_name":"群名或空","lookback_days":14,"reason":"..."} 且 operations=[]，严禁跳过飞书检索直接作答。\n' +
      '   - 如果 has_feishu_context 为 true，严禁再触发 feishu_action（必须置为 null），请直接结合 feishu_context 与现有看板生成最终答复与 operations。\n' +
      '   - 生成 operations 时，若 todos 中已有同主题未完成待办，优先使用 update_item 将其关联到目标事项（填 topic_id 或 topic_ref_name），不要重复 create_item 相同内容；仅针对飞书新发现的动作使用 create_item。\n' +
      '   - 如果用户只是查询看板现状、新增/修改/挂起/归类待办或拆分事项（且未要求去飞书拉取/搜索），feishu_action 置为 null。\n' +
      '5. 返回 JSON 结构：\n' +
      '{\n' +
      '  "reply": "给用户的中文答复，简要说明结论或本批变更思路",\n' +
      '  "feishu_action": null 或 {"type":"full_sync","reason":"..."} 或 {"type":"search_feishu","queries":[],"person_name":"","chat_name":"","lookback_days":7,"reason":"..."},\n' +
      '  "operations": [\n' +
      '    {\n' +
      '      "type": "create_item"|"update_item"|"create_topic"|"update_topic"|"add_topic_log",\n' +
      '      "summary": "1句话清晰描述这条改动，用于给用户预览勾选",\n' +
      '      // create_item: section("todo"|"standup"), title, category, sub_tag, priority("high"|"medium"|"low"), due_date, prepare, ask_who, topic_id(可空), topic_ref_name(要关联的新建或已有事项名), source_label, source_url\n' +
      '      // update_item: item_id(必填真实id), title, category, sub_tag, priority, due_date, prepare, ask_who, topic_id, topic_ref_name, on_hold(boolean), done(boolean), pinned(boolean) — 仅填需要修改的字段\n' +
      '      // create_topic: name, category, parent_id(可空), parent_ref_name(父事项名), status("active"|"blocked"|"on_hold"), summary, lead_owner, contacts([{"role":"前端|后端|教研|UI|产品|投放|其他","name":"姓名"}])\n' +
      '      // update_topic: topic_id(必填真实id), name, category, parent_id, parent_ref_name, status("active"|"blocked"|"on_hold"), summary, lead_owner, contacts — 仅填需要修改的字段\n' +
      '      // add_topic_log: topic_id(或 topic_ref_name), log_date("YYYY-MM-DD"), content, source_label, source_url\n' +
      '    }\n' +
      '  ]\n' +
      '}';

    const chatMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
    ];
    if (Array.isArray(dto.history)) {
      for (const h of dto.history.slice(-8)) {
        const clean = h.content.trim();
        if (!clean) continue;
        chatMessages.push({
          role: h.role === 'assistant' ? 'assistant' : 'user',
          content: clean.slice(0, 1500),
        });
      }
    }
    chatMessages.push({
      role: 'user',
      content:
        `当前看板与上下文数据（JSON）：\n${JSON.stringify(contextPayload)}\n\n` +
        `用户当前指令：\n${userMessage}`,
    });

    const controller = new AbortController();
    const timeoutMs = Math.max(15000, Math.min(90000, storedLlm.timeoutSec * 1000));
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${storedLlm.apiKey}`,
          'User-Agent': 'OffworkRadar/1.0',
        },
        body: JSON.stringify({
          model: storedLlm.model,
          messages: chatMessages,
          temperature: 0.2,
        }),
        signal: controller.signal,
      });

      const rawText = await resp.text();
      if (!resp.ok) {
        const cleanErr = rawText.replaceAll(storedLlm.apiKey, '***').slice(0, 220);
        throw new BadRequestException(`大模型请求失败（HTTP ${resp.status}）：${cleanErr}`);
      }

      let outer: Record<string, unknown> = {};
      try {
        outer = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        throw new BadRequestException('大模型返回非 JSON 响应');
      }

      const choices = Array.isArray(outer.choices) ? outer.choices : [];
      const first = choices[0] as Record<string, unknown> | undefined;
      const msgObj = first?.message as Record<string, unknown> | undefined;
      const content = typeof msgObj?.content === 'string' ? msgObj.content.trim() : '';
      if (!content) {
        throw new BadRequestException('大模型返回内容为空，请重试或检查模型设置');
      }

      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return {
          reply: content.slice(0, 2000),
          engine: `${storedLlm.provider}:${storedLlm.model}`,
          feishuAction: null,
          operations: [],
          warnings: ['模型未返回结构化 JSON，已按纯文本回复展示'],
        };
      }

      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      } catch {
        return {
          reply: content.slice(0, 2000),
          engine: `${storedLlm.provider}:${storedLlm.model}`,
          feishuAction: null,
          operations: [],
          warnings: ['模型 JSON 解析失败，已按纯文本回复展示'],
        };
      }

      const warnings: string[] = [];
      let feishuAction: AssistantFeishuAction | null = null;
      const rawFa = parsed.feishu_action;
      if (!hasFeishuCtx && rawFa && typeof rawFa === 'object' && !Array.isArray(rawFa)) {
        const fa = rawFa as Record<string, unknown>;
        if (fa.type === 'full_sync') {
          feishuAction = {
            type: 'full_sync',
            reason:
              typeof fa.reason === 'string' && fa.reason.trim()
                ? fa.reason.trim().slice(0, 200)
                : '同步最新飞书消息并刷新看板',
          };
        } else if (fa.type === 'search_feishu') {
          const queries = Array.isArray(fa.queries)
            ? fa.queries
                .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
                .map((q) => q.trim().slice(0, 60))
                .slice(0, 5)
            : [];
          const personName =
            typeof fa.person_name === 'string' ? fa.person_name.trim().slice(0, 80) : '';
          const chatName =
            typeof fa.chat_name === 'string' ? fa.chat_name.trim().slice(0, 120) : '';
          if (queries.length > 0 || personName || chatName) {
            const rawDays =
              typeof fa.lookback_days === 'number' && Number.isFinite(fa.lookback_days)
                ? Math.max(1, Math.min(60, Math.round(fa.lookback_days)))
                : 7;
            feishuAction = {
              type: 'search_feishu',
              queries,
              personName: personName || undefined,
              chatName: chatName || undefined,
              lookbackDays: rawDays,
              reason:
                typeof fa.reason === 'string' && fa.reason.trim()
                  ? fa.reason.trim().slice(0, 200)
                  : '检索近期飞书沟通记录',
            };
          }
        }
      }

      const operations: AssistantOperation[] = [];
      const rawOps = Array.isArray(parsed.operations) ? parsed.operations : [];
      for (let idx = 0; idx < rawOps.length && operations.length < 30; idx += 1) {
        const entry = rawOps[idx];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const r = entry as Record<string, unknown>;
        const rawType = typeof r.type === 'string' ? r.type.trim() : '';
        if (
          rawType !== 'create_item' &&
          rawType !== 'update_item' &&
          rawType !== 'create_topic' &&
          rawType !== 'update_topic' &&
          rawType !== 'add_topic_log'
        ) {
          continue;
        }
        const opType: AssistantOperationType = rawType;
        const opId = `op_${Date.now()}_${idx}`;
        const rawTopicId =
          typeof r.topic_id === 'string' && validTopicIds.has(r.topic_id.trim())
            ? r.topic_id.trim()
            : undefined;
        const rawParentId =
          typeof r.parent_id === 'string' && validTopicIds.has(r.parent_id.trim())
            ? r.parent_id.trim()
            : undefined;
        const rawTopicRef =
          typeof r.topic_ref_name === 'string' ? r.topic_ref_name.trim().slice(0, 120) : undefined;
        const rawParentRef =
          typeof r.parent_ref_name === 'string' ? r.parent_ref_name.trim().slice(0, 120) : undefined;

        if (opType === 'create_item') {
          const title = typeof r.title === 'string' ? r.title.trim().slice(0, 500) : '';
          if (!title) continue;
          const section =
            typeof r.section === 'string' && isRadarSection(r.section) ? r.section : 'todo';
          const priority =
            typeof r.priority === 'string' && isRadarPriority(r.priority) ? r.priority : 'medium';
          operations.push({
            opId,
            type: 'create_item',
            summary:
              typeof r.summary === 'string' && r.summary.trim()
                ? r.summary.trim().slice(0, 260)
                : `新建${section === 'standup' ? '早会' : '待办'}：${title.slice(0, 48)}`,
            section,
            title,
            category:
              typeof r.category === 'string' && r.category.trim()
                ? r.category.trim().slice(0, 64)
                : '版本迭代',
            subTag:
              typeof r.sub_tag === 'string' && r.sub_tag.trim()
                ? r.sub_tag.trim().slice(0, 64)
                : '常规',
            priority,
            dueDate:
              typeof r.due_date === 'string' && r.due_date.trim()
                ? r.due_date.trim().slice(0, 32)
                : '待定',
            prepare: typeof r.prepare === 'string' ? r.prepare.trim().slice(0, 500) : '',
            askWho: typeof r.ask_who === 'string' ? r.ask_who.trim().slice(0, 200) : '',
            topicId: rawTopicId ?? null,
            topicRefName: rawTopicRef,
            sourceLabel:
              typeof r.source_label === 'string' && r.source_label.trim()
                ? r.source_label.trim().slice(0, 120)
                : 'AI工作台',
            sourceUrl: typeof r.source_url === 'string' ? r.source_url.trim().slice(0, 1000) : '',
            sourceContext:
              typeof r.source_context === 'string' ? r.source_context.trim().slice(0, 1800) : '',
          });
        } else if (opType === 'update_item') {
          const itemId = typeof r.item_id === 'string' ? r.item_id.trim() : '';
          if (!itemId || !validItemIds.has(itemId)) {
            warnings.push(`跳过无效待办更新（未找到匹配 ID：${itemId || '空'}）`);
            continue;
          }
          const op: AssistantOperation = {
            opId,
            type: 'update_item',
            itemId,
            summary:
              typeof r.summary === 'string' && r.summary.trim()
                ? r.summary.trim().slice(0, 260)
                : '更新已有待办内容',
          };
          if (typeof r.title === 'string' && r.title.trim()) {
            op.title = r.title.trim().slice(0, 500);
          }
          if (typeof r.category === 'string' && r.category.trim()) {
            op.category = r.category.trim().slice(0, 64);
          }
          if (typeof r.sub_tag === 'string' && r.sub_tag.trim()) {
            op.subTag = r.sub_tag.trim().slice(0, 64);
          }
          if (typeof r.priority === 'string' && isRadarPriority(r.priority)) {
            op.priority = r.priority;
          }
          if (typeof r.due_date === 'string' && r.due_date.trim()) {
            op.dueDate = r.due_date.trim().slice(0, 32);
          }
          if (typeof r.prepare === 'string') {
            op.prepare = r.prepare.trim().slice(0, 500);
          }
          if (typeof r.ask_who === 'string') {
            op.askWho = r.ask_who.trim().slice(0, 200);
          }
          if (rawTopicId !== undefined) {
            op.topicId = rawTopicId;
          } else if (r.topic_id === null) {
            op.topicId = null;
          }
          if (rawTopicRef) op.topicRefName = rawTopicRef;
          if (typeof r.on_hold === 'boolean') op.onHold = r.on_hold;
          if (typeof r.done === 'boolean') op.done = r.done;
          if (typeof r.pinned === 'boolean') op.pinned = r.pinned;
          operations.push(op);
        } else if (opType === 'create_topic') {
          const name = typeof r.name === 'string' ? r.name.trim().slice(0, 120) : '';
          if (!name) continue;
          if (r.status === 'done') {
            warnings.push(`事项「${name}」已拦截 AI 设定的已完结状态，自动调整为推进中`);
          }
          const contacts = Array.isArray(r.contacts)
            ? this.sanitizeTopicContacts(r.contacts as TopicContact[])
            : [];
          operations.push({
            opId,
            type: 'create_topic',
            summary:
              typeof r.summary === 'string' && r.summary.trim()
                ? r.summary.trim().slice(0, 260)
                : `新建事项：${name}`,
            name,
            category:
              typeof r.category === 'string' && r.category.trim()
                ? r.category.trim().slice(0, 64)
                : '版本迭代',
            parentId: rawParentId ?? null,
            parentRefName: rawParentRef,
            status: this.sanitizeAssistantTopicStatus(r.status) ?? 'active',
            topicSummary:
              typeof r.topic_summary === 'string'
                ? r.topic_summary.trim().slice(0, 1000)
                : typeof r.summary_text === 'string'
                  ? r.summary_text.trim().slice(0, 1000)
                  : '',
            leadOwner: typeof r.lead_owner === 'string' ? r.lead_owner.trim().slice(0, 120) : '',
            contacts,
          });
        } else if (opType === 'update_topic') {
          const topicTargetId = typeof r.topic_id === 'string' ? r.topic_id.trim() : '';
          if (!topicTargetId || !validTopicIds.has(topicTargetId)) {
            warnings.push(`跳过无效事项更新（未找到匹配 ID：${topicTargetId || '空'}）`);
            continue;
          }
          if (r.status === 'done') {
            warnings.push('已忽略 AI 将事项改为「已完结」的建议（已完结仅限手动修改）');
          }
          const op: AssistantOperation = {
            opId,
            type: 'update_topic',
            topicTargetId,
            summary:
              typeof r.summary === 'string' && r.summary.trim()
                ? r.summary.trim().slice(0, 260)
                : '更新事项信息',
          };
          if (typeof r.name === 'string' && r.name.trim()) {
            op.name = r.name.trim().slice(0, 120);
          }
          if (typeof r.category === 'string' && r.category.trim()) {
            op.category = r.category.trim().slice(0, 64);
          }
          if (rawParentId !== undefined) {
            op.parentId = rawParentId;
          } else if (r.parent_id === null) {
            op.parentId = null;
          }
          if (rawParentRef) op.parentRefName = rawParentRef;
          const safeStatus = this.sanitizeAssistantTopicStatus(r.status);
          if (safeStatus && r.status !== 'done') {
            op.status = safeStatus;
          }
          if (typeof r.topic_summary === 'string') {
            op.topicSummary = r.topic_summary.trim().slice(0, 1000);
          }
          if (typeof r.lead_owner === 'string') {
            op.leadOwner = r.lead_owner.trim().slice(0, 120);
          }
          if (Array.isArray(r.contacts)) {
            op.contacts = this.sanitizeTopicContacts(r.contacts as TopicContact[]);
          }
          operations.push(op);
        } else if (opType === 'add_topic_log') {
          const contentText = typeof r.content === 'string' ? r.content.trim().slice(0, 2000) : '';
          if (!contentText) continue;
          if (!rawTopicId && !rawTopicRef) continue;
          const rawDate = typeof r.log_date === 'string' ? r.log_date.trim() : '';
          const logDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : this.getTodayCnDate();
          operations.push({
            opId,
            type: 'add_topic_log',
            summary:
              typeof r.summary === 'string' && r.summary.trim()
                ? r.summary.trim().slice(0, 260)
                : `补充进展记录（${logDate}）`,
            topicId: rawTopicId,
            topicRefName: rawTopicRef,
            logDate,
            content: contentText,
            sourceLabel:
              typeof r.source_label === 'string' && r.source_label.trim()
                ? r.source_label.trim().slice(0, 120)
                : 'AI工作台',
            sourceUrl: typeof r.source_url === 'string' ? r.source_url.trim().slice(0, 1000) : '',
          });
        }
      }

      const replyText =
        typeof parsed.reply === 'string' && parsed.reply.trim()
          ? parsed.reply.trim().slice(0, 3000)
          : operations.length > 0
            ? `已为你整理 ${operations.length} 项待确认变更，请勾选核对后执行。`
            : feishuAction
              ? feishuAction.reason
              : '已完成分析。';

      return {
        reply: replyText,
        engine: `${storedLlm.provider}:${storedLlm.model}`,
        feishuAction,
        operations,
        warnings,
      };
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Cloud assistant LLM unreachable, fallback to local daemon: ${msg.slice(0, 140)}`);
      return this.queueLocalAssistantPlanJob(
        dto,
        '云端直连模型接口不可达，已自动转交电脑端大模型处理...',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async executeAssistantOperations(dto: AssistantExecuteDto): Promise<AssistantExecuteResponse> {
    const existingTopics = await this.db
      .select({ id: radarTopic.id, name: radarTopic.name, status: radarTopic.status })
      .from(radarTopic)
      .limit(300);

    const topicIdByName = new Map<string, string>();
    for (const tp of existingTopics) {
      if (tp.status === 'suggested') continue;
      const clean = tp.name.trim().toLowerCase();
      if (clean && !topicIdByName.has(clean)) {
        topicIdByName.set(clean, tp.id);
      }
    }

    const resolveTopicId = (id?: string | null, refName?: string): string | null | undefined => {
      if (id) return id;
      if (refName) {
        const matched = topicIdByName.get(refName.trim().toLowerCase());
        if (matched) return matched;
      }
      return id === null ? null : undefined;
    };

    const weightOf = (op: AssistantOperationDto): number => {
      if (op.type === 'create_topic') {
        return op.parentRefName && !op.parentId ? 1 : 0;
      }
      if (op.type === 'update_topic') return 2;
      if (op.type === 'create_item') return 3;
      if (op.type === 'update_item') return 4;
      return 5;
    };

    const ordered = [...dto.operations].sort((a, b) => weightOf(a) - weightOf(b));
    const results: AssistantExecuteItemResult[] = [];
    let appliedCount = 0;
    let failedCount = 0;

    for (const op of ordered) {
      try {
        if (op.type === 'create_topic') {
          const name = (op.name ?? '').trim();
          if (!name) throw new Error('事项名称不能为空');
          const resolvedParentId = resolveTopicId(op.parentId, op.parentRefName) ?? null;
          const created = await this.createTopic({
            name,
            category: (op.category ?? '版本迭代').trim() || '版本迭代',
            parentId: resolvedParentId,
            status: this.sanitizeAssistantTopicStatus(op.status) ?? 'active',
            summary: (op.topicSummary ?? '').trim(),
            leadOwner: (op.leadOwner ?? '').trim(),
            contacts: op.contacts ?? [],
          });
          topicIdByName.set(name.toLowerCase(), created.id);
          appliedCount += 1;
          results.push({
            opId: op.opId,
            type: op.type,
            ok: true,
            summary: op.summary,
            createdId: created.id,
          });
        } else if (op.type === 'update_topic') {
          const targetId = (op.topicTargetId ?? '').trim();
          if (!targetId) throw new Error('缺少目标事项 ID');
          const resolvedParentId =
            op.parentId !== undefined || op.parentRefName
              ? resolveTopicId(op.parentId, op.parentRefName)
              : undefined;
          const updated = await this.updateTopic(targetId, {
            ...(op.name !== undefined ? { name: op.name } : {}),
            ...(op.category !== undefined ? { category: op.category } : {}),
            ...(resolvedParentId !== undefined ? { parentId: resolvedParentId } : {}),
            ...(op.status ? { status: this.sanitizeAssistantTopicStatus(op.status) } : {}),
            ...(op.topicSummary !== undefined ? { summary: op.topicSummary } : {}),
            ...(op.leadOwner !== undefined ? { leadOwner: op.leadOwner } : {}),
            ...(op.contacts !== undefined ? { contacts: op.contacts } : {}),
          });
          topicIdByName.set(updated.name.trim().toLowerCase(), updated.id);
          appliedCount += 1;
          results.push({
            opId: op.opId,
            type: op.type,
            ok: true,
            summary: op.summary,
            createdId: updated.id,
          });
        } else if (op.type === 'create_item') {
          const title = (op.title ?? '').trim();
          if (!title) throw new Error('待办内容不能为空');
          const section = op.section === 'standup' ? 'standup' : 'todo';
          const resolvedTopicId = resolveTopicId(op.topicId, op.topicRefName) ?? null;
          const created = await this.createItem({
            section,
            title,
            category: (op.category ?? '版本迭代').trim() || '版本迭代',
            subTag: (op.subTag ?? '常规').trim() || '常规',
            priority: op.priority ?? 'medium',
            dueDate: (op.dueDate ?? '待定').trim() || '待定',
            prepare: (op.prepare ?? '').trim(),
            askWho: (op.askWho ?? '').trim(),
            topicId: resolvedTopicId,
          });
          if (op.sourceLabel || op.sourceUrl || op.sourceContext) {
            await this.db
              .update(radarItem)
              .set({
                ...(op.sourceLabel ? { sourceLabel: op.sourceLabel.trim().slice(0, 120) } : {}),
                ...(op.sourceUrl ? { sourceUrl: op.sourceUrl.trim().slice(0, 1000) } : {}),
                ...(op.sourceContext
                  ? { sourceContext: op.sourceContext.trim().slice(0, 2000) }
                  : {}),
              })
              .where(eq(radarItem.id, created.id));
          }
          appliedCount += 1;
          results.push({
            opId: op.opId,
            type: op.type,
            ok: true,
            summary: op.summary,
            createdId: created.id,
          });
        } else if (op.type === 'update_item') {
          const itemId = (op.itemId ?? '').trim();
          if (!itemId) throw new Error('缺少目标待办 ID');
          const resolvedTopicId =
            op.topicId !== undefined || op.topicRefName
              ? resolveTopicId(op.topicId, op.topicRefName)
              : undefined;
          const updated = await this.updateItem(itemId, {
            ...(op.title !== undefined ? { title: op.title } : {}),
            ...(op.category !== undefined ? { category: op.category } : {}),
            ...(op.subTag !== undefined ? { subTag: op.subTag } : {}),
            ...(op.priority !== undefined ? { priority: op.priority } : {}),
            ...(op.dueDate !== undefined ? { dueDate: op.dueDate } : {}),
            ...(op.prepare !== undefined ? { prepare: op.prepare } : {}),
            ...(op.askWho !== undefined ? { askWho: op.askWho } : {}),
            ...(resolvedTopicId !== undefined ? { topicId: resolvedTopicId } : {}),
            ...(typeof op.onHold === 'boolean' ? { onHold: op.onHold } : {}),
            ...(typeof op.done === 'boolean' ? { done: op.done } : {}),
            ...(typeof op.pinned === 'boolean' ? { pinned: op.pinned } : {}),
          });
          appliedCount += 1;
          results.push({
            opId: op.opId,
            type: op.type,
            ok: true,
            summary: op.summary,
            createdId: updated.id,
          });
        } else if (op.type === 'add_topic_log') {
          const targetTopicId = resolveTopicId(op.topicId, op.topicRefName);
          if (!targetTopicId) throw new Error('未找到要追加进展的目标事项');
          const content = (op.content ?? '').trim();
          if (!content) throw new Error('进展内容不能为空');
          const createdLog = await this.createTopicLog(targetTopicId, {
            logDate: op.logDate || this.getTodayCnDate(),
            content,
            sourceType: 'manual',
          });
          if (op.sourceLabel || op.sourceUrl) {
            await this.db
              .update(radarTopicLog)
              .set({
                ...(op.sourceLabel ? { sourceLabel: op.sourceLabel.trim().slice(0, 120) } : {}),
                ...(op.sourceUrl ? { sourceUrl: op.sourceUrl.trim().slice(0, 1000) } : {}),
              })
              .where(eq(radarTopicLog.id, createdLog.id));
          }
          appliedCount += 1;
          results.push({
            opId: op.opId,
            type: op.type,
            ok: true,
            summary: op.summary,
            createdId: createdLog.id,
          });
        }
      } catch (err) {
        failedCount += 1;
        results.push({
          opId: op.opId,
          type: op.type,
          ok: false,
          summary: op.summary,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.logger.log(`Executed assistant operations: applied=${appliedCount}, failed=${failedCount}`);
    return { appliedCount, failedCount, results };
  }
}
