import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GitMerge, Plus, Trash2, X } from 'lucide-react';
import type { RadarItemDto, TopicContact, TopicDto, TopicStatus } from '@shared/api.interface';
import TopicContactsEditor, { mergePendingContact } from './TopicContactsEditor';

interface TopicSuggestModalProps {
  suggestedTopics: TopicDto[];
  formalTopics: TopicDto[];
  todos: RadarItemDto[];
  categories: string[];
  onClose: () => void;
  onConfirmTopic: (
    id: string,
    payload: {
      name: string;
      summary: string;
      category: string;
      status: TopicStatus;
      leadOwner: string;
      contacts: TopicContact[];
      parentId?: string | null;
    },
  ) => Promise<void>;
  onMergeTopic: (sourceId: string, targetTopicId: string) => Promise<void>;
  onDeleteTopic: (id: string) => Promise<void>;
}

interface DraftState {
  name: string;
  summary: string;
  category: string;
  status: 'active' | 'blocked' | 'on_hold';
  leadOwner: string;
  contacts: TopicContact[];
  parentId: string;
  mergeTargetId: string;
}

export default function TopicSuggestModal({
  suggestedTopics,
  formalTopics,
  todos,
  categories,
  onClose,
  onConfirmTopic,
  onMergeTopic,
  onDeleteTopic,
}: TopicSuggestModalProps) {
  const [drafts, setDrafts] = useState<Record<string, DraftState>>({});
  const pendingContactRefs = useRef<Record<string, React.MutableRefObject<TopicContact | null>>>({});
  const getPendingRef = (id: string): React.MutableRefObject<TopicContact | null> => {
    if (!pendingContactRefs.current[id]) {
      pendingContactRefs.current[id] = { current: null };
    }
    return pendingContactRefs.current[id];
  };
  const [busyId, setBusyId] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  const availableCategories: string[] = useMemo(() => {
    const list: string[] = [...categories];
    for (const st of suggestedTopics) {
      if (st.category && !list.includes(st.category)) list.push(st.category);
    }
    if (list.length === 0) list.push('版本迭代');
    return list;
  }, [categories, suggestedTopics]);

  const formalById: Map<string, TopicDto> = useMemo(() => {
    const map = new Map<string, TopicDto>();
    for (const ft of formalTopics) {
      map.set(ft.id, ft);
    }
    return map;
  }, [formalTopics]);

  const topLevelFormalTopics: TopicDto[] = useMemo(
    () => formalTopics.filter((ft: TopicDto) => !ft.parentId || !formalById.has(ft.parentId)),
    [formalTopics, formalById],
  );

  const topicDisplayLabel = (ft: TopicDto): string => {
    if (ft.parentId && formalById.has(ft.parentId)) {
      return `${formalById.get(ft.parentId)!.name} / ${ft.name}`;
    }
    return ft.name;
  };

  useEffect(() => {
    setDrafts((prev: Record<string, DraftState>) => {
      const next: Record<string, DraftState> = { ...prev };
      const defaultMergeId: string = formalTopics[0]?.id ?? '';
      for (const st of suggestedTopics) {
        if (!next[st.id]) {
          next[st.id] = {
            name: st.name,
            summary: st.summary,
            category: st.category || '版本迭代',
            status:
              st.status === 'blocked'
                ? 'blocked'
                : st.status === 'on_hold'
                  ? 'on_hold'
                  : 'active',
            leadOwner: st.leadOwner || '',
            contacts: st.contacts || [],
            parentId: '',
            mergeTargetId: defaultMergeId,
          };
        }
      }
      return next;
    });
  }, [suggestedTopics, formalTopics]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyId) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busyId]);

  const updateDraft = (id: string, patch: Partial<DraftState>) => {
    setDrafts((prev: Record<string, DraftState>) => {
      const curr = prev[id];
      if (!curr) return prev;
      return { ...prev, [id]: { ...curr, ...patch } };
    });
  };

  const handleConfirm = async (st: TopicDto) => {
    const draft = drafts[st.id];
    const cleanName: string = (draft?.name ?? st.name).trim();
    if (!cleanName) {
      setErrorMsg('事项名称不能为空');
      return;
    }
    setBusyId(st.id);
    setErrorMsg('');
    try {
      const mergedContacts: TopicContact[] = mergePendingContact(
        draft?.contacts ?? st.contacts ?? [],
        getPendingRef(st.id).current,
      );
      await onConfirmTopic(st.id, {
        name: cleanName,
        summary: (draft?.summary ?? st.summary).trim(),
        category: draft?.category || st.category || '版本迭代',
        status: draft?.status ?? 'active',
        leadOwner: (draft?.leadOwner ?? st.leadOwner ?? '').trim(),
        contacts: mergedContacts,
        parentId: draft?.parentId || null,
      });
    } catch {
      setErrorMsg('确认加入事项失败，请重试');
    } finally {
      setBusyId('');
    }
  };

  const handleMerge = async (st: TopicDto) => {
    const targetId: string = drafts[st.id]?.mergeTargetId || formalTopics[0]?.id || '';
    if (!targetId) {
      setErrorMsg('当前没有可合并的已有事项');
      return;
    }
    setBusyId(st.id);
    setErrorMsg('');
    try {
      await onMergeTopic(st.id, targetId);
    } catch {
      setErrorMsg('合并事项失败，请重试');
    } finally {
      setBusyId('');
    }
  };

  const handleIgnore = async (st: TopicDto) => {
    setBusyId(st.id);
    setErrorMsg('');
    try {
      await onDeleteTopic(st.id);
    } catch {
      setErrorMsg('忽略事项失败，请重试');
    } finally {
      setBusyId('');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="确认新识别事项"
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
    >
      <button
        type="button"
        aria-label="关闭弹窗"
        onClick={() => {
          if (!busyId) onClose();
        }}
        className="fixed inset-0 bg-[#0F172A]/40"
      />

      <div className="relative z-10 flex max-h-[90vh] w-full flex-col overflow-hidden rounded-t-xl border border-[#E2E8F0] bg-white shadow-xl sm:max-w-2xl sm:rounded-xl">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#1E293B]">
              新识别事项待确认（{suggestedTopics.length}）
            </h2>
            <p className="mt-0.5 text-xs text-[#64748B]">
              飞书同步新发现的跨日重点事项，可编辑后纳入追踪、合并到已有事项或直接忽略。
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!busyId) onClose();
            }}
            className="cursor-pointer rounded-md p-1 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {errorMsg ? (
            <div className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
              {errorMsg}
            </div>
          ) : null}

          {suggestedTopics.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#CBD5E1] py-10 text-center text-xs text-[#64748B]">
              待确认的新事项已全部处理完毕。
            </div>
          ) : (
            suggestedTopics.map((st: TopicDto) => {
              const draft: DraftState = drafts[st.id] ?? {
                name: st.name,
                summary: st.summary,
                category: st.category || '版本迭代',
                status: 'active',
                leadOwner: st.leadOwner || '',
                contacts: st.contacts || [],
                parentId: '',
                mergeTargetId: formalTopics[0]?.id ?? '',
              };
              const linkedTodosCount: number = todos.filter(
                (td: RadarItemDto) => td.topicId === st.id && !td.done,
              ).length;
              const isBusy: boolean = busyId === st.id;

              return (
                <div
                  key={st.id}
                  className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs"
                >
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                    <div className="sm:col-span-6">
                      <label className="mb-1 block font-medium text-[#475569]">事项名称</label>
                      <input
                        type="text"
                        maxLength={120}
                        value={draft.name}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          updateDraft(st.id, { name: e.target.value })
                        }
                        className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs font-medium text-[#1E293B] outline-none focus:border-[#2563EB]"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="mb-1 block font-medium text-[#475569]">归属分组</label>
                      <select
                        value={draft.category}
                        onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                          updateDraft(st.id, { category: e.target.value })
                        }
                        className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                      >
                        {availableCategories.map((c: string) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <label className="mb-1 block font-medium text-[#475569]">初始状态</label>
                      <select
                        value={draft.status}
                        onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                          updateDraft(st.id, {
                            status:
                              e.target.value === 'blocked'
                                ? 'blocked'
                                : e.target.value === 'on_hold'
                                  ? 'on_hold'
                                  : 'active',
                          })
                        }
                        className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                      >
                        <option value="active">推进中</option>
                        <option value="blocked">有卡点</option>
                        <option value="on_hold">已挂起</option>
                      </select>
                    </div>
                  </div>

                  <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                    <div className="sm:col-span-4">
                      <label className="mb-1 block font-medium text-[#475569]">归属父事项（可选）</label>
                      <select
                        value={draft.parentId}
                        onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                          updateDraft(st.id, { parentId: e.target.value })
                        }
                        className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                      >
                        <option value="">作为独立顶级事项</option>
                        {topLevelFormalTopics.map((pt: TopicDto) => (
                          <option key={pt.id} value={pt.id}>
                            子属于：{pt.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-6">
                      <label className="mb-1 block font-medium text-[#475569]">负责人</label>
                      <input
                        type="text"
                        maxLength={120}
                        value={draft.leadOwner}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          updateDraft(st.id, { leadOwner: e.target.value })
                        }
                        placeholder="如 张三 / 李四"
                        className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                      />
                    </div>
                  </div>

                  <div className="mt-2.5">
                    <label className="mb-1 block font-medium text-[#475569]">阶段摘要</label>
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={draft.summary}
                      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                        updateDraft(st.id, { summary: e.target.value })
                      }
                      placeholder="分点描述当前进展与结论（支持换行）"
                      className="w-full resize-y rounded-md border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB]"
                    />
                  </div>

                  <div className="mt-2.5">
                    <label className="mb-1 block font-medium text-[#475569]">沟通人（职责与姓名）</label>
                    <TopicContactsEditor
                      contacts={draft.contacts}
                      onChange={(next: TopicContact[]) => updateDraft(st.id, { contacts: next })}
                      pendingRef={getPendingRef(st.id)}
                    />
                  </div>

                  {st.logs.length > 0 || linkedTodosCount > 0 ? (
                    <div className="mt-2.5 space-y-1 rounded border border-[#E2E8F0] bg-white px-2.5 py-2 text-[11px] text-[#475569]">
                      <div className="flex flex-wrap items-center gap-2 text-[#64748B]">
                        <span>已有进度：{st.logs.length} 条</span>
                        <span>关联待办：{linkedTodosCount} 项</span>
                        {st.owners ? <span>相关人：{st.owners}</span> : null}
                      </div>
                      {st.logs.slice(0, 2).map((lg) => (
                        <div key={lg.id} className="truncate text-[#334155]">
                          {lg.logDate} · {lg.content}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConfirm(st)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#2563EB] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        确认加入
                      </button>

                      {formalTopics.length > 0 ? (
                        <div className="inline-flex items-center gap-1">
                          <select
                            value={draft.mergeTargetId}
                            onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                              updateDraft(st.id, { mergeTargetId: e.target.value })
                            }
                            className="h-7 max-w-[150px] rounded-md border border-[#CBD5E1] bg-white px-1.5 text-[11px] text-[#1E293B] outline-none"
                          >
                            {formalTopics.map((ft: TopicDto) => (
                              <option key={ft.id} value={ft.id}>
                                {topicDisplayLabel(ft)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={isBusy || !draft.mergeTargetId}
                            onClick={() => void handleMerge(st)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2 py-1 text-[11px] font-medium text-[#334155] hover:bg-[#F1F5F9] disabled:opacity-50"
                          >
                            <GitMerge className="h-3 w-3" />
                            合并到已有
                          </button>
                        </div>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleIgnore(st)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#64748B] hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      忽略删除
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex justify-end border-t border-[#E2E8F0] px-5 py-3">
          <button
            type="button"
            disabled={Boolean(busyId)}
            onClick={onClose}
            className="cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-3.5 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9]"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
