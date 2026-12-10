import React, { useEffect, useMemo, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import { X } from 'lucide-react';
import type {
  CreateRadarItemRequest,
  RadarItemDto,
  RadarPriority,
  TopicDto,
  UpdateRadarItemRequest,
} from '@shared/api.interface';

export interface CreateTodoDefaults {
  category?: string;
  subTag?: string;
  dueDate?: string;
  topicId?: string | null;
}

interface EditRadarItemModalProps {
  item?: RadarItemDto | null;
  createDefaults?: CreateTodoDefaults;
  categories: string[];
  topics?: TopicDto[];
  onClose: () => void;
  onSave?: (id: string, payload: UpdateRadarItemRequest) => Promise<void>;
  onCreate?: (payload: CreateRadarItemRequest) => Promise<void>;
}

const STANDUP_KINDS: readonly string[] = [
  '个人备忘',
  '需协调',
  '明日重点',
  '今日进展',
];

const PRIORITY_OPTIONS: ReadonlyArray<{
  value: RadarPriority;
  label: string;
  dotClass: string;
}> = [
  { value: 'high', label: '高', dotClass: 'bg-[#DC2626]' },
  { value: 'medium', label: '中', dotClass: 'bg-[#D97706]' },
  { value: 'low', label: '低', dotClass: 'bg-[#94A3B8]' },
];

interface ApiErrorShape {
  response?: {
    data?: {
      error?: {
        message?: string;
        fieldErrors?: Record<string, string[]>;
      };
    };
  };
}

function extractApiErrorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const shaped = err as ApiErrorShape;
    const msg = shaped.response?.data?.error?.message;
    if (msg) return msg;
    const fieldErrors = shaped.response?.data?.error?.fieldErrors;
    if (fieldErrors) {
      const firstList = Object.values(fieldErrors)[0];
      if (Array.isArray(firstList) && firstList[0]) {
        return firstList[0];
      }
    }
  }
  return '保存失败，请重试';
}

function formatOffsetDate(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + days);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function EditRadarItemModal({
  item,
  createDefaults,
  categories,
  topics = [],
  onClose,
  onSave,
  onCreate,
}: EditRadarItemModalProps) {
  const isCreate: boolean = !item;
  const isStandup: boolean = Boolean(item && item.section === 'standup');

  const initialTopicId: string = item?.topicId ?? createDefaults?.topicId ?? '';
  const initialCategory: string =
    item?.category ||
    createDefaults?.category ||
    (isStandup ? '个人备忘' : categories[0] || '版本迭代');

  const [title, setTitle] = useState<string>(item?.title ?? '');
  const [category, setCategory] = useState<string>(initialCategory);
  const [subTag, setSubTag] = useState<string>(item?.subTag || createDefaults?.subTag || '常规');
  const [priority, setPriority] = useState<RadarPriority>(item?.priority || 'medium');
  const [dueDate, setDueDate] = useState<string>(item?.dueDate || createDefaults?.dueDate || '待定');
  const [prepare, setPrepare] = useState<string>(item?.prepare || '');
  const [askWho, setAskWho] = useState<string>(item?.askWho || '');
  const [topicId, setTopicId] = useState<string>(initialTopicId);
  const [saving, setSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>('');

  const availableTopics: TopicDto[] = useMemo(() => {
    const activeTopicId = item?.topicId ?? createDefaults?.topicId ?? null;
    return topics.filter((t: TopicDto) => t.status !== 'suggested' || t.id === activeTopicId);
  }, [topics, item?.topicId, createDefaults?.topicId]);

  const availableCategories: string[] = useMemo(() => {
    const list: string[] = [...categories];
    const seedCat = item?.category || createDefaults?.category;
    if (seedCat && !list.includes(seedCat)) {
      list.push(seedCat);
    }
    if (list.length === 0) {
      list.push('日常协作');
    }
    return list;
  }, [categories, item?.category, createDefaults?.category]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, saving]);

  const submitForm = async () => {
    if (saving) return;

    const cleanTitle: string = title.trim();
    if (!cleanTitle) {
      setFormError('计划内容不能为空');
      return;
    }

    setSaving(true);
    setFormError('');

    try {
      if (item && onSave) {
        const payload: UpdateRadarItemRequest = isStandup
          ? {
              title: cleanTitle,
              category: category.trim() || '个人备忘',
            }
          : {
              title: cleanTitle,
              category: category.trim() || '日常协作',
              subTag: subTag.trim() || '常规',
              priority,
              dueDate: dueDate.trim() || '待定',
              prepare: prepare.trim(),
              askWho: askWho.trim(),
              topicId: topicId ? topicId : null,
            };
        await onSave(item.id, payload);
      } else if (!item && onCreate) {
        const payload: CreateRadarItemRequest = {
          section: 'todo',
          title: cleanTitle,
          category: category.trim() || '日常协作',
          subTag: subTag.trim() || '常规',
          priority,
          dueDate: dueDate.trim() || '待定',
          prepare: prepare.trim(),
          askWho: askWho.trim(),
          topicId: topicId ? topicId : null,
        };
        await onCreate(payload);
      }
    } catch (err: unknown) {
      logger.error(isCreate ? '新建待办计划失败' : '保存编辑计划失败', err);
      setFormError(extractApiErrorMessage(err));
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await submitForm();
  };

  const modalTitle: string = isCreate
    ? '新建待办计划'
    : isStandup
      ? '编辑早会事项'
      : '编辑待办计划';

  const handleTextareaEnterSave = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitForm();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
    >
      <button
        type="button"
        aria-label={isCreate ? '关闭新建弹窗' : '关闭编辑弹窗'}
        onClick={() => {
          if (!saving) onClose();
        }}
        className="absolute inset-0 cursor-default bg-black/50 backdrop-blur-[1px]"
      />

      <form
        onSubmit={(e: React.FormEvent<HTMLFormElement>) => void handleSubmit(e)}
        className="relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-xl border border-[#E2E8F0] bg-white p-4 shadow-xl sm:rounded-xl sm:p-5"
      >
        <div className="mb-4 flex items-center justify-between border-b border-[#E2E8F0] pb-3">
          <h3 className="text-sm font-semibold text-[#1E293B]">{modalTitle}</h3>
          <button
            type="button"
            aria-label={isCreate ? '关闭新建弹窗' : '关闭编辑弹窗'}
            disabled={saving}
            onClick={onClose}
            className="inline-flex cursor-pointer items-center justify-center rounded p-1 text-[#64748B] transition hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {formError ? (
          <div className="mb-3 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
            {formError}
          </div>
        ) : null}

        <div className="space-y-3.5 text-xs">
          {isStandup ? (
            <>
              <div>
                <div className="mb-1.5 font-medium text-[#1E293B]">早会分类</div>
                <div role="radiogroup" aria-label="早会分类" className="flex flex-wrap gap-1.5">
                  {STANDUP_KINDS.map((kind: string) => {
                    const selected: boolean = category === kind;
                    return (
                      <button
                        key={kind}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setCategory(kind)}
                        className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                          selected
                            ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                            : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B] hover:border-[#CBD5E1] hover:text-[#1E293B]'
                        }`}
                      >
                        {kind}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  htmlFor="edit-standup-title"
                  className="mb-1.5 block font-medium text-[#1E293B]"
                >
                  计划内容
                </label>
                <textarea
                  id="edit-standup-title"
                  rows={3}
                  maxLength={500}
                  value={title}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setTitle(e.target.value)
                  }
                  onKeyDown={handleTextareaEnterSave}
                  placeholder="输入早会同步内容（Enter 保存，Shift+Enter 换行）"
                  className="w-full resize-y rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label
                  htmlFor="edit-todo-title"
                  className="mb-1.5 block font-medium text-[#1E293B]"
                >
                  计划标题
                </label>
                <textarea
                  id="edit-todo-title"
                  autoFocus
                  rows={2}
                  maxLength={500}
                  value={title}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setTitle(e.target.value)
                  }
                  onKeyDown={handleTextareaEnterSave}
                  placeholder="输入待办计划标题（Enter 保存，Shift+Enter 换行）"
                  className="w-full resize-y rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <div className="mb-1.5 font-medium text-[#1E293B]">优先级</div>
                  <div role="radiogroup" aria-label="优先级" className="flex gap-1.5">
                    {PRIORITY_OPTIONS.map(
                      (opt: { value: RadarPriority; label: string; dotClass: string }) => {
                        const selected: boolean = priority === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setPriority(opt.value)}
                            className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition ${
                              selected
                                ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                                : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B] hover:border-[#CBD5E1] hover:text-[#1E293B]'
                            }`}
                          >
                            <span className={`h-2 w-2 rounded-full ${opt.dotClass}`} />
                            <span>{opt.label}</span>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="edit-todo-category"
                    className="mb-1.5 block font-medium text-[#1E293B]"
                  >
                    所属分组
                  </label>
                  <select
                    id="edit-todo-category"
                    value={category}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      setCategory(e.target.value)
                    }
                    className="h-8 w-full rounded-md border border-[#E2E8F0] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                  >
                    {availableCategories.map((cat: string) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="edit-todo-subtag"
                    className="mb-1.5 block font-medium text-[#1E293B]"
                  >
                    子标签
                  </label>
                  <input
                    id="edit-todo-subtag"
                    type="text"
                    maxLength={64}
                    value={subTag}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSubTag(e.target.value)
                    }
                    placeholder="如 V1.5 / 权限改造"
                    className="h-8 w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                  />
                </div>

                <div>
                  <label
                    htmlFor="edit-todo-due"
                    className="mb-1.5 block font-medium text-[#1E293B]"
                  >
                    截止时间
                  </label>
                  <input
                    id="edit-todo-due"
                    type="text"
                    maxLength={32}
                    value={dueDate}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setDueDate(e.target.value)
                    }
                    placeholder="如 2026-11-28 或 待定"
                    className="h-8 w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {[
                      { label: '今天', val: formatOffsetDate(0) },
                      { label: '明天', val: formatOffsetDate(1) },
                      { label: '本版本内', val: '本版本内' },
                      { label: '待定', val: '待定' },
                    ].map((quick: { label: string; val: string }) => (
                      <button
                        key={quick.label}
                        type="button"
                        onClick={() => setDueDate(quick.val)}
                        className="cursor-pointer rounded border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[11px] text-[#64748B] hover:border-[#2563EB] hover:text-[#2563EB]"
                      >
                        {quick.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {availableTopics.length > 0 ? (
                <div>
                  <label
                    htmlFor="edit-todo-topic"
                    className="mb-1.5 block font-medium text-[#1E293B]"
                  >
                    关联追踪事项
                  </label>
                  <select
                    id="edit-todo-topic"
                    value={topicId}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      setTopicId(e.target.value)
                    }
                    className="h-8 w-full rounded-md border border-[#E2E8F0] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                  >
                    <option value="">不关联事项</option>
                    {(() => {
                      const byId = new Map<string, TopicDto>(
                        availableTopics.map((tp: TopicDto) => [tp.id, tp]),
                      );
                      const topList = availableTopics.filter(
                        (tp: TopicDto) => !tp.parentId || !byId.has(tp.parentId),
                      );
                      const childrenMap = new Map<string, TopicDto[]>();
                      for (const tp of availableTopics) {
                        if (tp.parentId && byId.has(tp.parentId)) {
                          const list = childrenMap.get(tp.parentId) ?? [];
                          list.push(tp);
                          childrenMap.set(tp.parentId, list);
                        }
                      }
                      const statusSuffix = (tp: TopicDto): string =>
                        tp.status === 'done'
                          ? '（已完结）'
                          : tp.status === 'blocked'
                            ? '（有卡点）'
                            : tp.status === 'on_hold'
                              ? '（已挂起）'
                              : '';
                      const options: React.ReactNode[] = [];
                      for (const p of topList) {
                        options.push(
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {statusSuffix(p)}
                          </option>,
                        );
                        for (const c of childrenMap.get(p.id) ?? []) {
                          options.push(
                            <option key={c.id} value={c.id}>
                              {`  └ ${c.name}（${p.name}）${statusSuffix(c)}`}
                            </option>,
                          );
                        }
                      }
                      return options;
                    })()}
                  </select>
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="edit-todo-prepare"
                    className="mb-1.5 block font-medium text-[#1E293B]"
                  >
                    需准备
                  </label>
                  <textarea
                    id="edit-todo-prepare"
                    rows={3}
                    maxLength={1000}
                    value={prepare}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setPrepare(e.target.value)
                    }
                    onKeyDown={handleTextareaEnterSave}
                    placeholder="暂无（Enter 保存，Shift+Enter 换行）"
                    className="w-full resize-y rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                  />
                </div>

                <div>
                  <label
                    htmlFor="edit-todo-ask"
                    className="mb-1.5 block font-medium text-[#1E293B]"
                  >
                    需沟通
                  </label>
                  <textarea
                    id="edit-todo-ask"
                    rows={3}
                    maxLength={500}
                    value={askWho}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setAskWho(e.target.value)
                    }
                    onKeyDown={handleTextareaEnterSave}
                    placeholder="暂无需追问（Enter 保存，Shift+Enter 换行）"
                    className="w-full resize-y rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                  />
                </div>
              </div>
            </>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2 border-t border-[#E2E8F0] pt-3">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="h-8 cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-3.5 text-xs font-medium text-[#64748B] transition hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !title.trim()}
            className="h-8 cursor-pointer rounded-md bg-[#2563EB] px-4 text-xs font-medium text-white transition hover:bg-[#1D4ED8] disabled:opacity-50"
          >
            {isCreate ? (saving ? '创建中...' : '创建') : saving ? '保存中...' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
