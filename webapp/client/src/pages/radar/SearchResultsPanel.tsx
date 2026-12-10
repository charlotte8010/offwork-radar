import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Image as ImageIcon,
  Pin,
  Search,
  X,
} from 'lucide-react';
import type {
  RadarImageRef,
  RadarItemDto,
  RadarPriority,
  TopicContact,
  TopicDto,
  TopicLogDto,
  TopicStatus,
} from '@shared/api.interface';
import { renderHighlightedText, renderRichText } from './textUtils';

type SearchModuleFilter = 'all' | 'standup' | 'todo' | 'topic';

interface SearchResultsPanelProps {
  query: string;
  standupItems: RadarItemDto[];
  todoItems: RadarItemDto[];
  topics: TopicDto[];
  topicNameById: Map<string, string>;
  expandedContextIds: string[];
  onCloseSearch: () => void;
  onToggleDone: (item: RadarItemDto) => Promise<void>;
  onToggleHold: (item: RadarItemDto) => Promise<void>;
  onTogglePinItem: (item: RadarItemDto) => Promise<void>;
  onEditItem: (item: RadarItemDto) => void;
  onDeleteItem: (item: RadarItemDto) => Promise<void>;
  onToggleContext: (id: string) => void;
  onOpenImage: (images: RadarImageRef[], index: number) => void;
  onJumpToTodoItem: (item: RadarItemDto) => void;
  onJumpToTopic: (topicId: string) => void;
  onTogglePinTopic: (topic: TopicDto) => Promise<void>;
  toLingxiUrl: (url: string) => string;
  shouldOpenBlank: (url: string) => boolean;
}

function matchesAllKeywords(keywords: string[], fields: Array<string | undefined>): boolean {
  if (keywords.length === 0) return true;
  const hay: string = fields
    .filter((f: string | undefined): f is string => Boolean(f))
    .join('\n')
    .toLowerCase();
  return keywords.every((kw: string) => hay.includes(kw));
}

function priorityDotClass(priority: RadarPriority): string {
  if (priority === 'high') return 'bg-[#DC2626]';
  if (priority === 'low') return 'bg-[#94A3B8]';
  return 'bg-[#D97706]';
}

function topicStatusBadge(status: TopicStatus): { label: string; cls: string } {
  switch (status) {
    case 'blocked':
      return { label: '有卡点', cls: 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]' };
    case 'on_hold':
      return { label: '已挂起', cls: 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]' };
    case 'done':
      return { label: '已完结', cls: 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]' };
    case 'suggested':
      return { label: '待确认', cls: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]' };
    default:
      return { label: '推进中', cls: 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]' };
  }
}

function itemStateBadge(item: RadarItemDto): { label: string; cls: string } | null {
  if (item.done) {
    return { label: '已归档', cls: 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]' };
  }
  if (item.onHold) {
    return { label: '已挂起', cls: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]' };
  }
  return null;
}

export default function SearchResultsPanel({
  query,
  standupItems,
  todoItems,
  topics,
  topicNameById,
  expandedContextIds,
  onCloseSearch,
  onToggleDone,
  onToggleHold,
  onTogglePinItem,
  onEditItem,
  onDeleteItem,
  onToggleContext,
  onOpenImage,
  onJumpToTodoItem,
  onJumpToTopic,
  onTogglePinTopic,
  toLingxiUrl,
  shouldOpenBlank,
}: SearchResultsPanelProps) {
  const [moduleFilter, setModuleFilter] = useState<SearchModuleFilter>('all');

  const keywords: string[] = useMemo(
    () =>
      query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((k: string) => k.length > 0),
    [query],
  );

  const matchedStandup: RadarItemDto[] = useMemo(() => {
    return standupItems
      .filter((item: RadarItemDto) =>
        matchesAllKeywords(keywords, [
          item.title,
          item.category,
          item.sourceLabel,
          item.sourceContext,
        ]),
      )
      .sort((a: RadarItemDto, b: RadarItemDto) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        return Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      });
  }, [standupItems, keywords]);

  const matchedTodos: RadarItemDto[] = useMemo(() => {
    return todoItems
      .filter((item: RadarItemDto) =>
        matchesAllKeywords(keywords, [
          item.title,
          item.category,
          item.subTag,
          item.prepare,
          item.askWho,
          item.sourceLabel,
          item.sourceContext,
          item.topicId ? topicNameById.get(item.topicId) : '',
        ]),
      )
      .sort((a: RadarItemDto, b: RadarItemDto) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        return Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      });
  }, [todoItems, keywords, topicNameById]);

  const topicById: Map<string, TopicDto> = useMemo(() => {
    const map = new Map<string, TopicDto>();
    for (const tp of topics) {
      map.set(tp.id, tp);
    }
    return map;
  }, [topics]);

  const matchedTopics: Array<{ topic: TopicDto; matchedLogs: TopicLogDto[] }> = useMemo(() => {
    const res: Array<{ topic: TopicDto; matchedLogs: TopicLogDto[] }> = [];
    for (const tp of topics) {
      const parentName = tp.parentId ? topicById.get(tp.parentId)?.name ?? '' : '';
      const matchedLogs: TopicLogDto[] = tp.logs.filter((lg: TopicLogDto) =>
        matchesAllKeywords(keywords, [lg.content, lg.logDate, lg.sourceLabel, lg.sourceContext]),
      );
      const metaMatched: boolean = matchesAllKeywords(keywords, [
        tp.name,
        parentName,
        tp.category,
        tp.summary,
        tp.leadOwner,
        tp.owners,
        tp.contacts.map((c: TopicContact) => `${c.role} ${c.name}`).join(' '),
      ]);
      const combinedMatched: boolean =
        metaMatched ||
        matchedLogs.length > 0 ||
        matchesAllKeywords(keywords, [
          tp.name,
          parentName,
          tp.summary,
          tp.leadOwner,
          ...tp.logs.map((lg: TopicLogDto) => lg.content),
        ]);

      if (combinedMatched) {
        res.push({
          topic: tp,
          matchedLogs: matchedLogs.slice(0, 3),
        });
      }
    }
    return res.sort(
      (a: { topic: TopicDto }, b: { topic: TopicDto }) =>
        Number(Boolean(b.topic.pinned)) - Number(Boolean(a.topic.pinned)),
    );
  }, [topics, topicById, keywords]);

  const totalCount: number = matchedStandup.length + matchedTodos.length + matchedTopics.length;
  const showStandup: boolean =
    (moduleFilter === 'all' || moduleFilter === 'standup') && matchedStandup.length > 0;
  const showTodo: boolean =
    (moduleFilter === 'all' || moduleFilter === 'todo') && matchedTodos.length > 0;
  const showTopic: boolean =
    (moduleFilter === 'all' || moduleFilter === 'topic') && matchedTopics.length > 0;

  return (
    <div className="space-y-5">
      {/* Search Result Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[#BFDBFE] bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#475569]">
          <Search className="h-3.5 w-3.5 text-[#2563EB]" />
          <span>
            关键词 <strong className="text-[#1E293B]">{query.trim()}</strong> 共命中{' '}
            <strong className="text-[#2563EB] tabular-nums">{totalCount}</strong> 条结果
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'all', label: `全部 (${totalCount})` },
              { key: 'standup', label: `早会 (${matchedStandup.length})` },
              { key: 'todo', label: `待办 (${matchedTodos.length})` },
              { key: 'topic', label: `事项进度 (${matchedTopics.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setModuleFilter(tab.key)}
              className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs transition ${
                moduleFilter === tab.key
                  ? 'border-[#2563EB] bg-[#EFF6FF] font-semibold text-[#2563EB]'
                  : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              {tab.label}
            </button>
          ))}

          <button
            type="button"
            onClick={onCloseSearch}
            className="ml-1 inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
          >
            <X className="h-3.5 w-3.5" />
            <span>清空搜索</span>
          </button>
        </div>
      </div>

      {totalCount === 0 ? (
        <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-white px-6 py-12 text-center text-xs text-[#64748B]">
          未在早会、待办与事项进度中找到与「{query.trim()}」匹配的内容。
        </div>
      ) : null}

      {/* Module 1: Standup */}
      {showStandup ? (
        <section className="rounded-lg border border-[#BFDBFE] border-t-[3px] border-t-[#2563EB] bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-[#1E293B]">早会</h2>
              <span className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 text-[11px] font-medium text-[#2563EB] tabular-nums">
                {matchedStandup.length} 条命中
              </span>
            </div>
          </div>

          <div className="space-y-2">
            {matchedStandup.map((item: RadarItemDto) => {
              const badge = itemStateBadge(item);
              const isExpanded: boolean = expandedContextIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  className={`min-w-0 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 transition hover:border-[#CBD5E1] ${
                    item.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''
                  } ${item.done ? 'opacity-75' : ''}`}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={item.done}
                        onChange={() => void onToggleDone(item)}
                        className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[#2563EB]"
                      />
                      <span className="mt-0.5 shrink-0 rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#64748B]">
                        {renderHighlightedText(item.category || '个人备忘', query)}
                      </span>
                      {badge ? (
                        <span
                          className={`mt-0.5 shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      ) : null}
                      <span
                        onClick={() => void onToggleDone(item)}
                        className={`min-w-0 flex-1 cursor-pointer text-sm leading-relaxed break-words [overflow-wrap:anywhere] ${
                          item.done ? 'text-[#64748B] line-through' : 'text-[#1E293B]'
                        }`}
                      >
                        {renderRichText(item.title, { toLingxiUrl, shouldOpenBlank, query })}
                      </span>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2.5 pl-6 text-xs sm:pl-0 sm:pt-0.5">
                      {!item.done ? (
                        <button
                          type="button"
                          title={item.pinned ? '取消置顶' : '置顶'}
                          onClick={() => void onTogglePinItem(item)}
                          className={`cursor-pointer p-0.5 transition ${
                            item.pinned
                              ? 'text-[#2563EB]'
                              : 'text-[#94A3B8] hover:text-[#2563EB]'
                          }`}
                        >
                          <Pin className={`h-3.5 w-3.5 ${item.pinned ? 'fill-[#2563EB]' : ''}`} />
                        </button>
                      ) : null}
                      {item.sourceImages.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => onOpenImage(item.sourceImages, 0)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#2563EB]"
                        >
                          <ImageIcon className="h-3 w-3" />
                          <span>图片 ({item.sourceImages.length})</span>
                        </button>
                      ) : null}
                      {item.sourceContext ? (
                        <button
                          type="button"
                          onClick={() => onToggleContext(item.id)}
                          className="cursor-pointer text-[#2563EB] hover:underline"
                        >
                          {isExpanded ? '收起原文' : '看原文'}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => onEditItem(item)}
                        className="cursor-pointer text-[#64748B] hover:text-[#2563EB]"
                      >
                        编辑
                      </button>
                      {!item.done ? (
                        <button
                          type="button"
                          onClick={() => void onToggleHold(item)}
                          className="cursor-pointer text-[#B45309] hover:underline"
                        >
                          {item.onHold ? '恢复' : '挂起'}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void onDeleteItem(item)}
                        className="cursor-pointer text-[#94A3B8] hover:text-[#DC2626]"
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  {isExpanded && item.sourceContext ? (
                    <div className="mt-2 min-w-0 rounded border border-[#E2E8F0] bg-white px-2.5 py-2 text-xs leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere]">
                      {renderRichText(item.sourceContext, { toLingxiUrl, shouldOpenBlank, query })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Module 2: Todos */}
      {showTodo ? (
        <section className="rounded-lg border border-[#E2E8F0] bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-[#1E293B]">待办事项</h2>
              <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[11px] font-medium text-[#475569] tabular-nums">
                {matchedTodos.length} 条命中
              </span>
            </div>
          </div>

          <div className="space-y-2.5">
            {matchedTodos.map((item: RadarItemDto) => {
              const badge = itemStateBadge(item);
              const isExpanded: boolean = expandedContextIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  className={`min-w-0 rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-3 transition hover:border-[#CBD5E1] ${
                    item.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''
                  } ${item.done ? 'opacity-75' : ''}`}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={item.done}
                        onChange={() => void onToggleDone(item)}
                        className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[#2563EB]"
                      />
                      <span
                        className={`mt-2 h-[7px] w-[7px] shrink-0 rounded-full ${priorityDotClass(
                          item.priority,
                        )}`}
                      />
                      <span
                        onClick={() => void onToggleDone(item)}
                        className={`min-w-0 flex-1 cursor-pointer whitespace-pre-line text-sm font-medium leading-relaxed break-words [overflow-wrap:anywhere] ${
                          item.done ? 'text-[#64748B] line-through' : 'text-[#1E293B]'
                        }`}
                      >
                        {renderRichText(item.title, { toLingxiUrl, shouldOpenBlank, query })}
                      </span>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6 text-xs sm:pl-0">
                      {!item.done ? (
                        <button
                          type="button"
                          title={item.pinned ? '取消置顶' : '置顶'}
                          onClick={() => void onTogglePinItem(item)}
                          className={`cursor-pointer p-0.5 transition ${
                            item.pinned
                              ? 'text-[#2563EB]'
                              : 'text-[#94A3B8] hover:text-[#2563EB]'
                          }`}
                        >
                          <Pin className={`h-3.5 w-3.5 ${item.pinned ? 'fill-[#2563EB]' : ''}`} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => onJumpToTodoItem(item)}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[11px] font-medium text-[#1E293B] hover:border-[#2563EB] hover:text-[#2563EB]"
                      >
                        <span>{renderHighlightedText(item.category || '日常协作', query)}</span>
                        <ArrowUpRight className="h-3 w-3 text-[#64748B]" />
                      </button>
                      {item.subTag ? (
                        <span className="rounded border border-[#E2E8F0] bg-[#F1F5F9] px-2 py-0.5 text-[11px] text-[#64748B]">
                          {renderHighlightedText(item.subTag, query)}
                        </span>
                      ) : null}
                      {badge ? (
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      ) : null}
                      <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-xs text-[#64748B] tabular-nums">
                        截止：{item.dueDate || '待定'}
                      </span>
                      <button
                        type="button"
                        onClick={() => onEditItem(item)}
                        className="ml-1 cursor-pointer text-xs text-[#64748B] hover:text-[#2563EB]"
                      >
                        编辑
                      </button>
                      {!item.done ? (
                        <button
                          type="button"
                          onClick={() => void onToggleHold(item)}
                          className="cursor-pointer text-xs text-[#B45309] hover:underline"
                        >
                          {item.onHold ? '恢复' : '挂起'}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 pl-6 text-xs text-[#64748B] sm:grid-cols-3">
                    <div className="min-w-0 whitespace-pre-line break-words [overflow-wrap:anywhere]">
                      <span className="font-medium text-[#1E293B]">需准备：</span>
                      {item.prepare
                        ? renderRichText(item.prepare, { toLingxiUrl, shouldOpenBlank, query })
                        : '暂无'}
                    </div>
                    <div className="min-w-0 whitespace-pre-line break-words [overflow-wrap:anywhere]">
                      <span className="font-medium text-[#1E293B]">需沟通：</span>
                      {item.askWho
                        ? renderRichText(item.askWho, { toLingxiUrl, shouldOpenBlank, query })
                        : '暂无需追问'}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 break-words [overflow-wrap:anywhere]">
                      <span>
                        <span className="font-medium text-[#1E293B]">来源：</span>
                        {item.sourceUrl ? (
                          <a
                            href={toLingxiUrl(item.sourceUrl)}
                            target={shouldOpenBlank(item.sourceUrl) ? '_blank' : undefined}
                            rel={
                              shouldOpenBlank(item.sourceUrl) ? 'noopener noreferrer' : undefined
                            }
                            className="text-[#2563EB] hover:underline"
                          >
                            {renderHighlightedText(item.sourceLabel || '查看原文', query)}
                          </a>
                        ) : (
                          <span>
                            {renderHighlightedText(item.sourceLabel || '飞书消息', query)}
                          </span>
                        )}
                      </span>
                      {item.sourceContext ? (
                        <button
                          type="button"
                          onClick={() => onToggleContext(item.id)}
                          className="cursor-pointer rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                        >
                          {isExpanded ? '收起原文' : '看原文'}
                        </button>
                      ) : null}
                      {item.sourceImages.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => onOpenImage(item.sourceImages, 0)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#2563EB]"
                        >
                          <ImageIcon className="h-3 w-3" />
                          <span>图片 ({item.sourceImages.length})</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {isExpanded && item.sourceContext ? (
                    <div className="mt-2 ml-6 min-w-0 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-xs leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere]">
                      {renderRichText(item.sourceContext, { toLingxiUrl, shouldOpenBlank, query })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Module 3: Topic Progress */}
      {showTopic ? (
        <section className="rounded-lg border border-[#E2E8F0] bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-[#1E293B]">事项进度</h2>
              <span className="rounded border border-[#C7D2FE] bg-[#EEF2FF] px-2 py-0.5 text-[11px] font-medium text-[#4338CA] tabular-nums">
                {matchedTopics.length} 项命中
              </span>
            </div>
          </div>

          <div className="space-y-2.5">
            {matchedTopics.map(({ topic, matchedLogs }) => {
              const badge = topicStatusBadge(topic.status);
              const parentTopic = topic.parentId ? topicById.get(topic.parentId) : undefined;
              return (
                <div
                  key={topic.id}
                  className={`min-w-0 rounded-lg border border-[#E2E8F0] bg-white p-3.5 transition hover:border-[#CBD5E1] ${
                    topic.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''
                  }`}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                      {parentTopic ? (
                        <span className="shrink-0 whitespace-nowrap rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 text-[11px] font-medium text-[#475569]">
                          {renderHighlightedText(parentTopic.name, query)} /
                        </span>
                      ) : null}
                      <span className="text-sm font-semibold text-[#1E293B] break-words [overflow-wrap:anywhere]">
                        {renderHighlightedText(topic.name, query)}
                      </span>
                      <span
                        className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] text-[#64748B]">
                        {renderHighlightedText(topic.category || '版本迭代', query)}
                      </span>
                      {topic.leadOwner ? (
                        <span className="text-[11px] text-[#64748B]">
                          负责人：{renderHighlightedText(topic.leadOwner, query)}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex max-w-full flex-wrap items-center gap-2 sm:shrink-0">
                      <button
                        type="button"
                        title={topic.pinned ? '取消置顶' : '置顶事项'}
                        onClick={() => void onTogglePinTopic(topic)}
                        className={`cursor-pointer p-1 transition ${
                          topic.pinned
                            ? 'text-[#2563EB]'
                            : 'text-[#94A3B8] hover:text-[#2563EB]'
                        }`}
                      >
                        <Pin className={`h-3.5 w-3.5 ${topic.pinned ? 'fill-[#2563EB]' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onJumpToTopic(topic.id)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1 text-xs font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                      >
                        <span>查看详情</span>
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {topic.summary ? (
                    <p className="mt-1.5 min-w-0 whitespace-pre-line text-xs leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere]">
                      {renderRichText(topic.summary, { toLingxiUrl, shouldOpenBlank, query })}
                    </p>
                  ) : null}

                  {matchedLogs.length > 0 ? (
                    <div className="mt-2.5 space-y-1 border-t border-[#F1F5F9] pt-2">
                      <div className="text-[11px] font-medium text-[#64748B]">命中进展记录</div>
                      {matchedLogs.map((lg: TopicLogDto) => (
                        <div
                          key={lg.id}
                          className="min-w-0 whitespace-pre-line text-xs leading-relaxed text-[#334155] break-words [overflow-wrap:anywhere]"
                        >
                          <span className="mr-1.5 text-[11px] text-[#64748B] tabular-nums">
                            {lg.logDate}
                          </span>
                          {renderRichText(lg.content, { toLingxiUrl, shouldOpenBlank, query })}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
