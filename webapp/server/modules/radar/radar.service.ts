import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@lark-apaas/fullstack-nestjs-core';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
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
  SyncStatusDto,
  TestLlmConfigResponse,
  TopicContact,
  TopicDto,
  TopicLogDto,
  TopicStatus,
  isLlmProvider,
  isRadarPriority,
  isRadarSection,
  isSyncRequestStatus,
  isTopicLogSource,
  isTopicStatus,
} from '@shared/api.interface';
import { radarItem, radarMeta, radarTopic, radarTopicLog } from '@server/database/schema';
import {
  CreateRadarItemDto,
  CreateTopicDto,
  CreateTopicLogDto,
  FetchLlmModelsDto,
  RestoreCategoryDto,
  RestoreRadarItemDto,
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
const LLM_CONFIG_META_KEY = 'llm_config';
const PINNED_META_KEY = 'pinned_ids';
const TOPIC_PARENTS_META_KEY = 'topic_parents';
const SYNC_RUNNING_STALE_MS = 4 * 60 * 1000;
const SYNC_PENDING_STALE_MS = 60 * 1000;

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
      .orderBy(desc(radarTopic.lastActivityDate), desc(radarTopic.updatedAt))
      .limit(200);

    const rawTopicParents = await this.getTopicParentsStore();
    const resolvedTopicParents = this.resolveTopicParentMap(topicRows, rawTopicParents);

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
      .sort((a: TopicDto, b: TopicDto) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (a.pinned && b.pinned) {
          return (pinnedTopicIndex.get(a.id) ?? 0) - (pinnedTopicIndex.get(b.id) ?? 0);
        }
        const wa: number = TOPIC_STATUS_SORT_WEIGHT[a.status];
        const wb: number = TOPIC_STATUS_SORT_WEIGHT[b.status];
        if (wa !== wb) return wa - wb;
        if (a.lastActivityDate !== b.lastActivityDate) {
          return b.lastActivityDate.localeCompare(a.lastActivityDate);
        }
        return b.updatedAt.localeCompare(a.updatedAt);
      });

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
    let nextParentId: string | null = topicParents[id] ?? null;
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
}
