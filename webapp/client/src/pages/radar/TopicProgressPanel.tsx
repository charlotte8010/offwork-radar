import React, { useEffect, useMemo, useRef, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  GitMerge,
  Image as ImageIcon,
  LayoutList,
  Link2,
  PauseCircle,
  Pencil,
  Pin,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  RadarImageRef,
  RadarItemDto,
  TopicContact,
  TopicDto,
  TopicLogDto,
  TopicLogSource,
  TopicStatus,
} from '@shared/api.interface';
import { radarApi } from '@/api';
import TopicContactsEditor, {
  contactRoleBadgeClass,
  mergePendingContact,
} from './TopicContactsEditor';
import { renderRichText } from './textUtils';

type TopicFilterTab = 'ongoing' | 'blocked' | 'on_hold' | 'done' | 'all';
type TopicViewMode = 'split' | 'cards';

const VIEW_STORAGE_KEY = 'offwork_radar_topic_view';

interface TopicProgressPanelProps {
  topics: TopicDto[];
  todos: RadarItemDto[];
  categories: string[];
  selectedTopicId: string;
  onSelectTopicId: (id: string) => void;
  onBoardRefresh: () => Promise<void>;
  onToggleTodo: (item: RadarItemDto) => Promise<void>;
  onToggleHoldTodo: (item: RadarItemDto) => Promise<void>;
  onEditTodo: (item: RadarItemDto) => void;
  onCreateTodoForTopic: (topic: TopicDto, title: string, dueDate: string) => Promise<void>;
  onAssignTodoTopic: (todoId: string, topicId: string | null) => Promise<void>;
  onOpenImage: (images: RadarImageRef[], index: number, title: string) => void;
  onOpenSuggestModal: () => void;
  onTogglePinTopic: (topic: TopicDto) => Promise<void>;
  toLingxiUrl: (url: string) => string;
  shouldOpenBlank: (rawUrl: string) => boolean;
}

function getTodayCnDate(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

function formatShortDate(isoDate: string): string {
  if (!isoDate || isoDate.length < 10) return isoDate || '暂无';
  return isoDate.slice(5, 10);
}

function statusMeta(status: TopicStatus): { label: string; badgeClass: string; dotClass: string } {
  if (status === 'blocked') {
    return {
      label: '有卡点',
      badgeClass: 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]',
      dotClass: 'bg-[#DC2626]',
    };
  }
  if (status === 'on_hold') {
    return {
      label: '已挂起',
      badgeClass: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]',
      dotClass: 'bg-[#D97706]',
    };
  }
  if (status === 'done') {
    return {
      label: '已完结',
      badgeClass: 'border-[#E2E8F0] bg-[#F1F5F9] text-[#64748B]',
      dotClass: 'bg-[#94A3B8]',
    };
  }
  if (status === 'suggested') {
    return {
      label: '待确认',
      badgeClass: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]',
      dotClass: 'bg-[#D97706]',
    };
  }
  return {
    label: '推进中',
    badgeClass: 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]',
    dotClass: 'bg-[#2563EB]',
  };
}

function logSourceMeta(sourceType: TopicLogSource): { label: string; cls: string } {
  if (sourceType === 'feishu') {
    return { label: '飞书', cls: 'bg-[#EFF6FF] text-[#2563EB]' };
  }
  if (sourceType === 'todo_done') {
    return { label: '待办完成', cls: 'bg-[#ECFDF5] text-[#059669]' };
  }
  return { label: '手动', cls: 'bg-[#F1F5F9] text-[#475569]' };
}

export default function TopicProgressPanel({
  topics,
  todos,
  categories,
  selectedTopicId,
  onSelectTopicId,
  onBoardRefresh,
  onToggleTodo,
  onToggleHoldTodo,
  onEditTodo,
  onCreateTodoForTopic,
  onAssignTodoTopic,
  onOpenImage,
  onOpenSuggestModal,
  onTogglePinTopic,
  toLingxiUrl,
  shouldOpenBlank,
}: TopicProgressPanelProps) {
  const [filterTab, setFilterTab] = useState<TopicFilterTab>('ongoing');
  const [viewMode, setViewMode] = useState<TopicViewMode>(() => {
    if (typeof window === 'undefined') return 'split';
    const saved = window.localStorage.getItem(VIEW_STORAGE_KEY);
    return saved === 'cards' ? 'cards' : 'split';
  });
  const [expandedCardIds, setExpandedCardIds] = useState<string[]>([]);
  const [expandedHoldTodoTopicIds, setExpandedHoldTodoTopicIds] = useState<string[]>([]);
  const [copiedReport, setCopiedReport] = useState<boolean>(false);
  const [panelError, setPanelError] = useState<string>('');

  // Create topic form state
  const [showNewTopic, setShowNewTopic] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>('');
  const [newCategory, setNewCategory] = useState<string>(categories[0] || '版本迭代');
  const [newStatus, setNewStatus] = useState<'active' | 'blocked' | 'on_hold'>('active');
  const [newSummary, setNewSummary] = useState<string>('');
  const [newLeadOwner, setNewLeadOwner] = useState<string>('');
  const [newContacts, setNewContacts] = useState<TopicContact[]>([]);
  const newContactPendingRef = useRef<TopicContact | null>(null);
  const [creatingTopic, setCreatingTopic] = useState<boolean>(false);

  // Per-topic inline edit state
  const [editingTopicId, setEditingTopicId] = useState<string>('');
  const [editTopicName, setEditTopicName] = useState<string>('');
  const [editTopicSummary, setEditTopicSummary] = useState<string>('');
  const [editTopicLeadOwner, setEditTopicLeadOwner] = useState<string>('');
  const [editTopicContacts, setEditTopicContacts] = useState<TopicContact[]>([]);
  const editContactPendingRef = useRef<TopicContact | null>(null);
  const [editTopicCategory, setEditTopicCategory] = useState<string>('');
  const [savingTopicEdit, setSavingTopicEdit] = useState<boolean>(false);

  // Merge / Delete confirmation state
  const [mergingTopicId, setMergingTopicId] = useState<string>('');
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [deletingTopicId, setDeletingTopicId] = useState<string>('');

  // Quick todo creation & linking per topic
  const [addingTodoForTopicId, setAddingTodoForTopicId] = useState<string>('');
  const [quickTodoTitle, setQuickTodoTitle] = useState<string>('');
  const [quickTodoDue, setQuickTodoDue] = useState<string>('待定');
  const [linkTodoSelectMap, setLinkTodoSelectMap] = useState<Record<string, string>>({});

  // Quick log input per topic
  const [logTextMap, setLogTextMap] = useState<Record<string, string>>({});
  const [logDateMap, setLogDateMap] = useState<Record<string, string>>({});
  const [submittingLogTopicId, setSubmittingLogTopicId] = useState<string>('');

  // Inline log edit & context expand
  const [editingLogId, setEditingLogId] = useState<string>('');
  const [editLogDate, setEditLogDate] = useState<string>('');
  const [editLogContent, setEditLogContent] = useState<string>('');
  const [expandedLogContextIds, setExpandedLogContextIds] = useState<string[]>([]);

  const todayStr: string = getTodayCnDate();

  const handleChangeViewMode = (mode: TopicViewMode) => {
    setViewMode(mode);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VIEW_STORAGE_KEY, mode);
    }
  };

  const formalTopics: TopicDto[] = useMemo(
    () => topics.filter((t: TopicDto) => t.status !== 'suggested'),
    [topics],
  );

  const suggestedTopics: TopicDto[] = useMemo(
    () => topics.filter((t: TopicDto) => t.status === 'suggested'),
    [topics],
  );

  const activeTodosByTopic = useMemo(() => {
    const map = new Map<string, RadarItemDto[]>();
    for (const td of todos) {
      if (!td.done && !td.onHold && td.topicId) {
        const list = map.get(td.topicId) ?? [];
        list.push(td);
        map.set(td.topicId, list);
      }
    }
    return map;
  }, [todos]);

  const onHoldTodosByTopic = useMemo(() => {
    const map = new Map<string, RadarItemDto[]>();
    for (const td of todos) {
      if (!td.done && td.onHold && td.topicId) {
        const list = map.get(td.topicId) ?? [];
        list.push(td);
        map.set(td.topicId, list);
      }
    }
    return map;
  }, [todos]);

  const unlinkedActiveTodos: RadarItemDto[] = useMemo(
    () => todos.filter((td: RadarItemDto) => !td.done && !td.onHold && !td.topicId),
    [todos],
  );

  const counts = useMemo(() => {
    let ongoing = 0;
    let blocked = 0;
    let onHold = 0;
    let done = 0;
    for (const tp of formalTopics) {
      if (tp.status === 'active' || tp.status === 'blocked') ongoing += 1;
      if (tp.status === 'blocked') blocked += 1;
      if (tp.status === 'on_hold') onHold += 1;
      if (tp.status === 'done') done += 1;
    }
    return { ongoing, blocked, onHold, done, all: formalTopics.length };
  }, [formalTopics]);

  const filteredTopics: TopicDto[] = useMemo(() => {
    return formalTopics
      .filter((tp: TopicDto) => {
        if (filterTab === 'ongoing') return tp.status === 'active' || tp.status === 'blocked';
        if (filterTab === 'blocked') return tp.status === 'blocked';
        if (filterTab === 'on_hold') return tp.status === 'on_hold';
        if (filterTab === 'done') return tp.status === 'done';
        return true;
      })
      .sort(
        (a: TopicDto, b: TopicDto) =>
          Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)),
      );
  }, [formalTopics, filterTab]);

  const prevSelectedIdRef = useRef<string>('');

  // Keep selectedTopicId aligned with filterTab; only switch tab to 'all' when selectedTopicId itself changed from outside
  useEffect(() => {
    const prevSelectedId: string = prevSelectedIdRef.current;
    const selectionChanged: boolean = Boolean(selectedTopicId && selectedTopicId !== prevSelectedId);
    prevSelectedIdRef.current = selectedTopicId;

    const inFiltered: boolean = filteredTopics.some((t: TopicDto) => t.id === selectedTopicId);
    if (inFiltered) return;

    if (selectionChanged) {
      const inFormal: boolean = formalTopics.some((t: TopicDto) => t.id === selectedTopicId);
      if (inFormal) {
        setFilterTab('all');
        return;
      }
    }

    if (filteredTopics.length > 0) {
      prevSelectedIdRef.current = filteredTopics[0].id;
      onSelectTopicId(filteredTopics[0].id);
    }
  }, [filteredTopics, formalTopics, selectedTopicId, onSelectTopicId]);

  const activeSplitTopic: TopicDto | null = useMemo(() => {
    if (filteredTopics.length === 0) return null;
    return filteredTopics.find((t: TopicDto) => t.id === selectedTopicId) ?? filteredTopics[0];
  }, [filteredTopics, selectedTopicId]);

  const handleCreateTopic = async () => {
    const cleanName: string = newName.trim();
    if (!cleanName || creatingTopic) return;
    setCreatingTopic(true);
    setPanelError('');
    try {
      const mergedContacts: TopicContact[] = mergePendingContact(
        newContacts,
        newContactPendingRef.current,
      );
      const created: TopicDto = await radarApi.createTopic({
        name: cleanName,
        category: newCategory || '版本迭代',
        status: newStatus,
        summary: newSummary.trim(),
        leadOwner: newLeadOwner.trim(),
        contacts: mergedContacts,
      });
      setNewName('');
      setNewSummary('');
      setNewLeadOwner('');
      setNewContacts([]);
      newContactPendingRef.current = null;
      setShowNewTopic(false);
      await onBoardRefresh();
      onSelectTopicId(created.id);
      if (viewMode === 'cards') {
        setExpandedCardIds((prev: string[]) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      }
    } catch (err) {
      logger.error('新建事项失败', err);
      setPanelError('新建事项失败，请重试');
    } finally {
      setCreatingTopic(false);
    }
  };

  const handleStartEditTopic = (tp: TopicDto) => {
    setEditingTopicId(tp.id);
    setEditTopicName(tp.name);
    setEditTopicSummary(tp.summary);
    setEditTopicLeadOwner(tp.leadOwner || '');
    setEditTopicContacts(tp.contacts || []);
    editContactPendingRef.current = null;
    setEditTopicCategory(tp.category || '版本迭代');
    setMergingTopicId('');
    setDeletingTopicId('');
  };

  const handleSaveTopicEdit = async (topicId: string) => {
    const cleanName: string = editTopicName.trim();
    if (!cleanName || savingTopicEdit) return;
    setSavingTopicEdit(true);
    setPanelError('');
    try {
      const mergedContacts: TopicContact[] = mergePendingContact(
        editTopicContacts,
        editContactPendingRef.current,
      );
      await radarApi.updateTopic(topicId, {
        name: cleanName,
        summary: editTopicSummary.trim(),
        leadOwner: editTopicLeadOwner.trim(),
        contacts: mergedContacts,
        category: editTopicCategory || '版本迭代',
      });
      setEditingTopicId('');
      await onBoardRefresh();
    } catch (err) {
      logger.error('保存事项修改失败', err);
      setPanelError('保存事项修改失败，请重试');
    } finally {
      setSavingTopicEdit(false);
    }
  };

  const handleChangeTopicStatus = async (tp: TopicDto, nextStatus: TopicStatus) => {
    setPanelError('');
    try {
      await radarApi.updateTopic(tp.id, { status: nextStatus });
      await onBoardRefresh();
    } catch (err) {
      logger.error('更新事项状态失败', err);
      setPanelError('更新事项状态失败，请重试');
    }
  };

  const handleConfirmMerge = async (sourceId: string) => {
    if (!mergeTargetId || mergeTargetId === sourceId) return;
    setPanelError('');
    try {
      const merged: TopicDto = await radarApi.mergeTopic(sourceId, { targetTopicId: mergeTargetId });
      setMergingTopicId('');
      setMergeTargetId('');
      onSelectTopicId(merged.id);
      await onBoardRefresh();
    } catch (err) {
      logger.error('合并事项失败', err);
      setPanelError('合并事项失败，请重试');
    }
  };

  const handleConfirmDeleteTopic = async (topicId: string) => {
    setPanelError('');
    try {
      await radarApi.deleteTopic(topicId);
      setDeletingTopicId('');
      await onBoardRefresh();
    } catch (err) {
      logger.error('删除事项失败', err);
      setPanelError('删除事项失败，请重试');
    }
  };

  const handleAddLog = async (topicId: string) => {
    const content: string = (logTextMap[topicId] ?? '').trim();
    if (!content || submittingLogTopicId) return;
    const logDate: string = (logDateMap[topicId] || todayStr).trim() || todayStr;
    setSubmittingLogTopicId(topicId);
    setPanelError('');
    try {
      await radarApi.createTopicLog(topicId, {
        logDate,
        content,
        sourceType: 'manual',
      });
      setLogTextMap((prev: Record<string, string>) => ({ ...prev, [topicId]: '' }));
      await onBoardRefresh();
    } catch (err) {
      logger.error('新增每日进度失败', err);
      setPanelError('记录进度失败，请重试');
    } finally {
      setSubmittingLogTopicId('');
    }
  };

  const handleSaveLogEdit = async (logId: string) => {
    const clean: string = editLogContent.trim();
    if (!clean) return;
    setPanelError('');
    try {
      await radarApi.updateTopicLog(logId, {
        logDate: editLogDate || todayStr,
        content: clean,
      });
      setEditingLogId('');
      await onBoardRefresh();
    } catch (err) {
      logger.error('更新进度记录失败', err);
      setPanelError('更新进度记录失败，请重试');
    }
  };

  const handleDeleteLog = async (logId: string) => {
    setPanelError('');
    try {
      await radarApi.deleteTopicLog(logId);
      await onBoardRefresh();
    } catch (err) {
      logger.error('删除进度记录失败', err);
      setPanelError('删除进度记录失败，请重试');
    }
  };

  const handleQuickCreateTodo = async (tp: TopicDto) => {
    const clean: string = quickTodoTitle.trim();
    if (!clean) return;
    setPanelError('');
    try {
      await onCreateTodoForTopic(tp, clean, quickTodoDue.trim() || '待定');
      setQuickTodoTitle('');
      setQuickTodoDue('待定');
      setAddingTodoForTopicId('');
    } catch {
      setPanelError('新增待办失败，请重试');
    }
  };

  const handleCopyReport = async () => {
    const targets: TopicDto[] = filteredTopics;
    if (targets.length === 0) return;
    const blocks: string[] = targets.map((tp: TopicDto) => {
      const meta = statusMeta(tp.status);
      const tpTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
      const lines: string[] = [`[${meta.label}] ${tp.name}`];
      if (tp.leadOwner) lines.push(`  负责人：${tp.leadOwner}`);
      if (tp.contacts.length > 0) {
        lines.push(`  沟通人：${tp.contacts.map((c: TopicContact) => `${c.role}-${c.name}`).join('、')}`);
      } else if (!tp.leadOwner && tp.owners) {
        lines.push(`  相关人：${tp.owners}`);
      }
      if (tp.summary) lines.push(`  当前阶段：${tp.summary}`);
      if (tp.logs.length > 0) {
        lines.push('  近期进度：');
        for (const lg of tp.logs.slice(0, 7)) {
          lines.push(`    - ${lg.logDate}：${lg.content}`);
        }
      }
      if (tpTodos.length > 0) {
        lines.push(`  剩余待办（${tpTodos.length}）：`);
        for (const td of tpTodos) {
          lines.push(`    - ${td.title}${td.dueDate && td.dueDate !== '待定' ? `（截止 ${td.dueDate}）` : ''}`);
        }
      } else {
        lines.push('  剩余待办：无');
      }
      return lines.join('\n');
    });

    const reportText: string = `【事项进度汇总 ${todayStr}】\n\n${blocks.join('\n\n')}`;
    try {
      await navigator.clipboard.writeText(reportText);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
    } catch (err) {
      logger.error('复制汇报失败', err);
      setPanelError('无法写入剪贴板，请检查浏览器权限');
    }
  };

  const toggleExpandCard = (id: string) => {
    setExpandedCardIds((prev: string[]) =>
      prev.includes(id) ? prev.filter((x: string) => x !== id) : [...prev, id],
    );
  };

  const toggleLogContext = (id: string) => {
    setExpandedLogContextIds((prev: string[]) =>
      prev.includes(id) ? prev.filter((x: string) => x !== id) : [...prev, id],
    );
  };

  const toggleHoldTodosExpand = (id: string) => {
    setExpandedHoldTodoTopicIds((prev: string[]) =>
      prev.includes(id) ? prev.filter((x: string) => x !== id) : [...prev, id],
    );
  };

  const renderTopicDetail = (tp: TopicDto, hideHeaderInCard = false) => {
    const tpTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
    const tpHoldTodos: RadarItemDto[] = onHoldTodosByTopic.get(tp.id) ?? [];
    const showHoldTodos: boolean = expandedHoldTodoTopicIds.includes(tp.id);
    const otherFormalTopics: TopicDto[] = formalTopics.filter((x: TopicDto) => x.id !== tp.id);
    const meta = statusMeta(tp.status);
    const isEditingThis: boolean = editingTopicId === tp.id;
    const isMergingThis: boolean = mergingTopicId === tp.id;
    const isDeletingThis: boolean = deletingTopicId === tp.id;
    const isAddingTodo: boolean = addingTodoForTopicId === tp.id;
    const selectedLinkTodoId: string = linkTodoSelectMap[tp.id] ?? '';

    // Group logs by date descending
    const logsByDate: Array<{ date: string; items: TopicLogDto[] }> = [];
    const dateIndexMap = new Map<string, number>();
    for (const lg of tp.logs) {
      const idx = dateIndexMap.get(lg.logDate);
      if (idx === undefined) {
        dateIndexMap.set(lg.logDate, logsByDate.length);
        logsByDate.push({ date: lg.logDate, items: [lg] });
      } else {
        logsByDate[idx].items.push(lg);
      }
    }

    return (
      <div className="space-y-4">
        {/* Topic Header & Inline Edit */}
        {!hideHeaderInCard ? (
          <div className="border-b border-[#E2E8F0] pb-3.5">
            {isEditingThis ? (
              <div className="space-y-2.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3 text-xs">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-6">
                    <label className="mb-1 block font-medium text-[#475569]">事项名称</label>
                    <input
                      type="text"
                      maxLength={120}
                      value={editTopicName}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setEditTopicName(e.target.value)
                      }
                      className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1 block font-medium text-[#475569]">归属分组</label>
                    <select
                      value={editTopicCategory}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        setEditTopicCategory(e.target.value)
                      }
                      className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    >
                      {categories.map((c: string) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1 block font-medium text-[#475569]">负责人</label>
                    <input
                      type="text"
                      maxLength={120}
                      value={editTopicLeadOwner}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setEditTopicLeadOwner(e.target.value)
                      }
                      placeholder="如 张三 / 李四"
                      className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#475569]">沟通人（职责与姓名）</label>
                  <TopicContactsEditor
                    contacts={editTopicContacts}
                    onChange={setEditTopicContacts}
                    pendingRef={editContactPendingRef}
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#475569]">当前阶段摘要</label>
                  <input
                    type="text"
                    maxLength={1000}
                    value={editTopicSummary}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setEditTopicSummary(e.target.value)
                    }
                    placeholder="一句话描述目前推进到哪一步"
                    className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingTopicEdit || !editTopicName.trim()}
                    onClick={() => void handleSaveTopicEdit(tp.id)}
                    className="cursor-pointer rounded-md bg-[#2563EB] px-3 py-1 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                  >
                    {savingTopicEdit ? '保存中...' : '保存'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingTopicId('')}
                    className="cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-3 py-1 text-xs text-[#64748B] hover:text-[#1E293B]"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-[#1E293B] break-words [overflow-wrap:anywhere]">
                        {tp.name}
                      </h3>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                      <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] text-[#64748B]">
                        {tp.category}
                      </span>
                    </div>
                    {tp.summary ? (
                      <p className="mt-1.5 min-w-0 text-xs leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere]">
                        {renderRichText(tp.summary, { toLingxiUrl, shouldOpenBlank })}
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#64748B]">
                      {tp.leadOwner ? (
                        <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-medium text-[#1E293B]">
                          负责人：{tp.leadOwner}
                        </span>
                      ) : null}
                      {tp.contacts.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[#64748B]">沟通：</span>
                          {tp.contacts.map((c: TopicContact, idx: number) => (
                            <span
                              key={`${c.role}-${c.name}-${idx}`}
                              className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${contactRoleBadgeClass(c.role)}`}
                            >
                              {c.role} · {c.name}
                            </span>
                          ))}
                        </div>
                      ) : !tp.leadOwner && tp.owners ? (
                        <span>相关人：{tp.owners}</span>
                      ) : null}
                      <span>最近更新：{tp.lastActivityDate || '暂无'}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      title={tp.pinned ? '取消置顶' : '置顶事项'}
                      onClick={() => void onTogglePinTopic(tp)}
                      className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs transition ${
                        tp.pinned
                          ? 'border-[#BFDBFE] bg-[#EFF6FF] font-medium text-[#2563EB]'
                          : 'border-[#E2E8F0] bg-white text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#2563EB]'
                      }`}
                    >
                      <Pin className={`h-3 w-3 ${tp.pinned ? 'fill-[#2563EB]' : ''}`} />
                      <span>{tp.pinned ? '已置顶' : '置顶'}</span>
                    </button>
                    <select
                      aria-label="修改事项状态"
                      value={tp.status}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        void handleChangeTopicStatus(tp, e.target.value as TopicStatus)
                      }
                      className="h-7 cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    >
                      <option value="active">推进中</option>
                      <option value="blocked">有卡点</option>
                      <option value="on_hold">已挂起</option>
                      <option value="done">已完结</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => handleStartEditTopic(tp)}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#475569] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
                    >
                      <Pencil className="h-3 w-3" />
                      编辑
                    </button>
                    {otherFormalTopics.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMergingTopicId(isMergingThis ? '' : tp.id);
                          setMergeTargetId(otherFormalTopics[0].id);
                          setDeletingTopicId('');
                        }}
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#475569] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
                      >
                        <GitMerge className="h-3 w-3" />
                        合并
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        setDeletingTopicId(isDeletingThis ? '' : tp.id);
                        setMergingTopicId('');
                      }}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#64748B] hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {isMergingThis ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-xs">
                    <span className="text-[#1E293B]">将本事项的进度和待办合并到：</span>
                    <select
                      value={mergeTargetId}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        setMergeTargetId(e.target.value)
                      }
                      className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B]"
                    >
                      {otherFormalTopics.map((ot: TopicDto) => (
                        <option key={ot.id} value={ot.id}>
                          {ot.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleConfirmMerge(tp.id)}
                      className="cursor-pointer rounded bg-[#2563EB] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1D4ED8]"
                    >
                      确认合并
                    </button>
                    <button
                      type="button"
                      onClick={() => setMergingTopicId('')}
                      className="cursor-pointer text-xs text-[#64748B] hover:text-[#1E293B]"
                    >
                      取消
                    </button>
                  </div>
                ) : null}

                {isDeletingThis ? (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                    <span>确定删除事项「{tp.name}」吗？（其历史每日进度会一并清除，关联待办仍保留在待办清单）</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleConfirmDeleteTopic(tp.id)}
                        className="cursor-pointer rounded bg-[#DC2626] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#B91C1C]"
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingTopicId('')}
                        className="cursor-pointer rounded border border-[#FCA5A5] bg-white px-2.5 py-1 text-xs text-[#991B1B]"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {/* Remaining Todos Section */}
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[#1E293B]">
              当前剩余待办 ({tpTodos.length})
            </h4>
            <div className="flex flex-wrap items-center gap-1.5">
              {unlinkedActiveTodos.length > 0 ? (
                <div className="inline-flex items-center gap-1">
                  <select
                    value={selectedLinkTodoId}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      setLinkTodoSelectMap((prev: Record<string, string>) => ({
                        ...prev,
                        [tp.id]: e.target.value,
                      }))
                    }
                    className="h-7 max-w-[175px] rounded-md border border-[#E2E8F0] bg-white px-2 text-[11px] text-[#475569] outline-none focus:border-[#2563EB]"
                  >
                    <option value="">关联现有待办...</option>
                    {unlinkedActiveTodos.map((td: RadarItemDto) => (
                      <option key={td.id} value={td.id}>
                        [{td.category}] {td.title.slice(0, 26)}
                      </option>
                    ))}
                  </select>
                  {selectedLinkTodoId ? (
                    <button
                      type="button"
                      onClick={() => {
                        const todoId: string = selectedLinkTodoId;
                        setLinkTodoSelectMap((prev: Record<string, string>) => ({
                          ...prev,
                          [tp.id]: '',
                        }));
                        void onAssignTodoTopic(todoId, tp.id);
                      }}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-[#EFF6FF] px-2 text-[11px] font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                    >
                      <Link2 className="h-3 w-3" />
                      关联
                    </button>
                  ) : null}
                </div>
              ) : null}

              <button
                type="button"
                onClick={() => {
                  setAddingTodoForTopicId(isAddingTodo ? '' : tp.id);
                  setQuickTodoTitle('');
                  setQuickTodoDue('待定');
                }}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-[11px] font-medium text-[#1E293B] hover:bg-[#F1F5F9]"
              >
                <Plus className="h-3 w-3" />
                加待办
              </button>
            </div>
          </div>

          {isAddingTodo ? (
            <div className="mb-2.5 flex flex-col gap-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] p-2.5 sm:flex-row">
              <input
                type="text"
                value={quickTodoTitle}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  setQuickTodoTitle(e.target.value)
                }
                onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                  if (e.key === 'Enter') void handleQuickCreateTodo(tp);
                }}
                placeholder="输入关联到此事项的新待办"
                className="h-7 flex-1 rounded border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
              />
              <input
                type="text"
                value={quickTodoDue}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  setQuickTodoDue(e.target.value)
                }
                placeholder="截止（如 12-05）"
                className="h-7 w-full rounded border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:w-28"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!quickTodoTitle.trim()}
                  onClick={() => void handleQuickCreateTodo(tp)}
                  className="h-7 cursor-pointer rounded bg-[#2563EB] px-2.5 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                >
                  添加
                </button>
                <button
                  type="button"
                  onClick={() => setAddingTodoForTopicId('')}
                  className="h-7 cursor-pointer rounded border border-[#E2E8F0] bg-white px-2 text-xs text-[#64748B]"
                >
                  取消
                </button>
              </div>
            </div>
          ) : null}

          {tpTodos.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2.5 text-xs text-[#64748B]">
              <span>该事项下暂无剩余待办。</span>
              {tp.status !== 'done' ? (
                <button
                  type="button"
                  onClick={() => void handleChangeTopicStatus(tp, 'done')}
                  className="cursor-pointer rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#059669] hover:border-[#059669] hover:bg-[#ECFDF5]"
                >
                  标记事项已完结
                </button>
              ) : null}
            </div>
          ) : (
            <ul className="divide-y divide-[#F1F5F9] rounded-lg border border-[#E2E8F0] bg-white">
              {tpTodos.map((td: RadarItemDto) => {
                const srcUrl: string = toLingxiUrl(td.sourceUrl);
                return (
                  <li key={td.id} className="flex items-start gap-2.5 px-3 py-2 text-xs">
                    <button
                      type="button"
                      aria-label={`完成 ${td.title}`}
                      onClick={() => void onToggleTodo(td)}
                      className="mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border border-[#CBD5E1] bg-white transition hover:border-[#2563EB]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium leading-snug text-[#1E293B]">{td.title}</span>
                        <div className="flex shrink-0 items-center gap-2 text-[11px] text-[#64748B]">
                          {td.dueDate && td.dueDate !== '待定' ? (
                            <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 tabular-nums">
                              截止 {td.dueDate}
                            </span>
                          ) : null}
                          {srcUrl ? (
                            <a
                              href={srcUrl}
                              target={shouldOpenBlank(td.sourceUrl) ? '_blank' : '_self'}
                              rel="noopener noreferrer"
                              className="text-[#2563EB] hover:underline"
                            >
                              来源
                            </a>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => onEditTodo(td)}
                            className="cursor-pointer hover:text-[#1E293B]"
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            title="暂时挂起（不归档，稍后处理）"
                            onClick={() => void onToggleHoldTodo(td)}
                            className="cursor-pointer text-[#B45309] hover:underline"
                          >
                            挂起
                          </button>
                          <button
                            type="button"
                            title="从本事项解绑"
                            onClick={() => void onAssignTodoTopic(td.id, null)}
                            className="cursor-pointer text-[#94A3B8] hover:text-[#DC2626]"
                          >
                            解绑
                          </button>
                        </div>
                      </div>
                      {td.askWho && td.askWho !== '暂无需追问' ? (
                        <div className="mt-0.5 text-[11px] text-[#64748B]">需确认：{td.askWho}</div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {tpHoldTodos.length > 0 ? (
            <div className="mt-2 rounded-md border border-[#FDE68A] bg-[#FFFBEB]/60 px-3 py-2 text-xs">
              <button
                type="button"
                onClick={() => toggleHoldTodosExpand(tp.id)}
                className="flex w-full cursor-pointer items-center justify-between text-left font-medium text-[#B45309]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <PauseCircle className="h-3.5 w-3.5" />
                  另有 {tpHoldTodos.length} 项已挂起待办（暂不处理）
                </span>
                <span>{showHoldTodos ? '收起' : '查看'}</span>
              </button>
              {showHoldTodos ? (
                <ul className="mt-2 space-y-1.5 border-t border-[#FDE68A]/70 pt-2">
                  {tpHoldTodos.map((ht: RadarItemDto) => (
                    <li
                      key={ht.id}
                      className="flex items-center justify-between gap-2 text-[11px] text-[#78350F]"
                    >
                      <span className="truncate">{ht.title}</span>
                      <button
                        type="button"
                        onClick={() => void onToggleHoldTodo(ht)}
                        className="shrink-0 cursor-pointer rounded border border-[#F59E0B] bg-white px-2 py-0.5 font-medium text-[#B45309] hover:bg-[#FEF3C7]"
                      >
                        恢复
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Daily Progress Timeline */}
        <div>
          <h4 className="mb-2 text-xs font-semibold text-[#1E293B]">
            每日进度时间轴 ({tp.logs.length})
          </h4>

          {/* Quick Append Log */}
          <div className="mb-3 flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={logTextMap[tp.id] ?? ''}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setLogTextMap((prev: Record<string, string>) => ({
                  ...prev,
                  [tp.id]: e.target.value,
                }))
              }
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                if (e.key === 'Enter') void handleAddLog(tp.id);
              }}
              placeholder="补记一条今日最新进展，回车保存..."
              className="h-8 flex-1 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-xs text-[#1E293B] outline-none placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white"
            />
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={logDateMap[tp.id] || todayStr}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  setLogDateMap((prev: Record<string, string>) => ({
                    ...prev,
                    [tp.id]: e.target.value,
                  }))
                }
                className="h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#475569] outline-none focus:border-[#2563EB]"
              />
              <button
                type="button"
                disabled={submittingLogTopicId === tp.id || !(logTextMap[tp.id] ?? '').trim()}
                onClick={() => void handleAddLog(tp.id)}
                className="h-8 cursor-pointer rounded-md bg-[#2563EB] px-3 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
              >
                记录
              </button>
            </div>
          </div>

          {logsByDate.length === 0 ? (
            <div className="rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3 py-4 text-center text-xs text-[#64748B]">
              暂无进度记录，可在上方手动补记一条，或等待下次飞书同步自动追加。
            </div>
          ) : (
            <div className="space-y-3">
              {logsByDate.map((group: { date: string; items: TopicLogDto[] }) => (
                <div key={group.date} className="relative pl-4">
                  <div className="absolute top-1.5 bottom-0 left-1.5 w-px bg-[#E2E8F0]" />
                  <div className="relative mb-1.5 flex items-center gap-2 text-xs font-semibold text-[#1E293B]">
                    <span className="absolute -left-3.5 h-2.5 w-2.5 rounded-full border-2 border-[#2563EB] bg-white" />
                    <span className="tabular-nums">{group.date}</span>
                    {group.date === todayStr ? (
                      <span className="rounded bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] font-medium text-[#2563EB]">
                        今天
                      </span>
                    ) : null}
                  </div>
                  <ul className="space-y-1.5">
                    {group.items.map((lg: TopicLogDto) => {
                      const srcMeta = logSourceMeta(lg.sourceType);
                      const isEditingLog: boolean = editingLogId === lg.id;
                      const showCtx: boolean = expandedLogContextIds.includes(lg.id);
                      const srcUrl: string = toLingxiUrl(lg.sourceUrl);

                      if (isEditingLog) {
                        return (
                          <li
                            key={lg.id}
                            className="space-y-2 rounded-md border border-[#2563EB] bg-[#F8FAFC] p-2.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="date"
                                value={editLogDate}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                  setEditLogDate(e.target.value)
                                }
                                className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B]"
                              />
                              <input
                                type="text"
                                value={editLogContent}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                  setEditLogContent(e.target.value)
                                }
                                onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                                  if (e.key === 'Enter') void handleSaveLogEdit(lg.id);
                                }}
                                className="h-7 flex-1 rounded border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleSaveLogEdit(lg.id)}
                                className="cursor-pointer rounded bg-[#2563EB] px-2.5 py-1 text-[11px] font-medium text-white"
                              >
                                保存
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingLogId('')}
                                className="cursor-pointer rounded border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#64748B]"
                              >
                                取消
                              </button>
                            </div>
                          </li>
                        );
                      }

                      return (
                        <li
                          key={lg.id}
                          className="rounded-md border border-[#E2E8F0] bg-white px-3 py-2 text-xs"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 leading-relaxed text-[#1E293B] break-words [overflow-wrap:anywhere]">
                              <span
                                className={`mr-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${srcMeta.cls}`}
                              >
                                {srcMeta.label}
                              </span>
                              <span>
                                {renderRichText(lg.content, { toLingxiUrl, shouldOpenBlank })}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-2 text-[11px] text-[#64748B]">
                              {lg.sourceImages.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenImage(lg.sourceImages, 0, lg.content)}
                                  className="inline-flex cursor-pointer items-center gap-0.5 text-[#2563EB] hover:underline"
                                >
                                  <ImageIcon className="h-3 w-3" />
                                  图片
                                </button>
                              ) : null}
                              {lg.sourceContext ? (
                                <button
                                  type="button"
                                  onClick={() => toggleLogContext(lg.id)}
                                  className="cursor-pointer text-[#2563EB] hover:underline"
                                >
                                  {showCtx ? '收起' : '原文'}
                                </button>
                              ) : null}
                              {srcUrl ? (
                                <a
                                  href={srcUrl}
                                  target={shouldOpenBlank(lg.sourceUrl) ? '_blank' : '_self'}
                                  rel="noopener noreferrer"
                                  className="text-[#2563EB] hover:underline"
                                >
                                  {lg.sourceLabel ? '来源' : '链接'}
                                </a>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingLogId(lg.id);
                                  setEditLogDate(lg.logDate);
                                  setEditLogContent(lg.content);
                                }}
                                className="cursor-pointer hover:text-[#1E293B]"
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteLog(lg.id)}
                                className="cursor-pointer text-[#94A3B8] hover:text-[#DC2626]"
                              >
                                删除
                              </button>
                            </div>
                          </div>

                          {showCtx && lg.sourceContext ? (
                            <div className="mt-2 min-w-0 whitespace-pre-wrap rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-[11px] leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere]">
                              {renderRichText(lg.sourceContext, { toLingxiUrl, shouldOpenBlank })}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="space-y-4">
      {panelError ? (
        <div className="flex items-center justify-between rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2 text-xs text-[#DC2626]">
          <span>{panelError}</span>
          <button type="button" onClick={() => setPanelError('')} className="cursor-pointer p-0.5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'ongoing', label: `进行中 (${counts.ongoing})` },
              { key: 'blocked', label: `有卡点 (${counts.blocked})` },
              { key: 'on_hold', label: `已挂起 (${counts.onHold})` },
              { key: 'done', label: `已完结 (${counts.done})` },
              { key: 'all', label: `全部 (${counts.all})` },
            ] as ReadonlyArray<{ key: TopicFilterTab; label: string }>
          ).map((item: { key: TopicFilterTab; label: string }) => {
            const active: boolean = filterTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setFilterTab(item.key)}
                className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium tabular-nums transition ${
                  active
                    ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                    : 'border-transparent bg-transparent text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]'
                }`}
              >
                {item.label}
              </button>
            );
          })}

          {suggestedTopics.length > 0 ? (
            <button
              type="button"
              onClick={onOpenSuggestModal}
              className="cursor-pointer rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1 text-xs font-medium text-[#B45309] transition hover:bg-[#FEF3C7]"
            >
              待确认新事项 ({suggestedTopics.length})
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* View Toggle */}
          <div className="inline-flex rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
            <button
              type="button"
              onClick={() => handleChangeViewMode('split')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition ${
                viewMode === 'split'
                  ? 'bg-white text-[#1E293B] shadow-xs'
                  : 'text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              双栏
            </button>
            <button
              type="button"
              onClick={() => handleChangeViewMode('cards')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium transition ${
                viewMode === 'cards'
                  ? 'bg-white text-[#1E293B] shadow-xs'
                  : 'text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              <LayoutList className="h-3.5 w-3.5" />
              卡片
            </button>
          </div>

          <button
            type="button"
            disabled={filteredTopics.length === 0}
            onClick={() => void handleCopyReport()}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-50"
          >
            {copiedReport ? (
              <>
                <Check className="h-3.5 w-3.5 text-[#059669]" />
                已复制
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                复制汇报
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowNewTopic((v: boolean) => !v)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8]"
          >
            <Plus className="h-3.5 w-3.5" />
            {showNewTopic ? '收起新建' : '新建事项'}
          </button>
        </div>
      </div>

      {/* Create New Topic Form */}
      {showNewTopic ? (
        <div className="space-y-2.5 rounded-xl border border-[#E2E8F0] bg-white p-4 text-xs">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
            <input
              type="text"
              value={newName}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewName(e.target.value)}
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                if (e.key === 'Enter') void handleCreateTopic();
              }}
              placeholder="事项名称（如 微信开放平台迁移 / 小程序迁移）"
              className="h-8 rounded-md border border-[#E2E8F0] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-5"
            />
            <select
              value={newCategory}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setNewCategory(e.target.value)}
              className="h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-3"
            >
              {categories.map((c: string) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              value={newStatus}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                setNewStatus(
                  e.target.value === 'blocked'
                    ? 'blocked'
                    : e.target.value === 'on_hold'
                      ? 'on_hold'
                      : 'active',
                )
              }
              className="h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-2"
            >
              <option value="active">推进中</option>
              <option value="blocked">有卡点</option>
              <option value="on_hold">已挂起</option>
            </select>
            <input
              type="text"
              maxLength={120}
              value={newLeadOwner}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewLeadOwner(e.target.value)}
              placeholder="负责人（如 张三 / 李四）"
              className="h-8 rounded-md border border-[#E2E8F0] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-2"
            />
          </div>
          <div>
            <div className="mb-1 font-medium text-[#475569]">沟通人（职责与姓名，可添加多人）</div>
            <TopicContactsEditor
              contacts={newContacts}
              onChange={setNewContacts}
              pendingRef={newContactPendingRef}
            />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={newSummary}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewSummary(e.target.value)}
              placeholder="当前阶段摘要（可选，如 资质材料已提交，等待审核生效）"
              className="h-8 flex-1 rounded-md border border-[#E2E8F0] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
            />
            <button
              type="button"
              disabled={creatingTopic || !newName.trim()}
              onClick={() => void handleCreateTopic()}
              className="h-8 cursor-pointer rounded-md bg-[#2563EB] px-4 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              {creatingTopic ? '保存中...' : '保存事项'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Main Content: Empty / Split / Cards */}
      {filteredTopics.length === 0 ? (
        <div className="rounded-xl border border-[#E2E8F0] bg-white px-6 py-12 text-center text-xs text-[#64748B]">
          当前筛选下暂无追踪事项，可点击右上角「新建事项」或切换至「全部」。
        </div>
      ) : viewMode === 'split' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left Directory */}
          <div className="space-y-1.5 rounded-xl border border-[#E2E8F0] bg-white p-2.5 lg:col-span-4">
            {filteredTopics.map((tp: TopicDto) => {
              const selected: boolean = activeSplitTopic?.id === tp.id;
              const tpTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
              const meta = statusMeta(tp.status);
              return (
                <div
                  key={tp.id}
                  onClick={() => onSelectTopicId(tp.id)}
                  className={`w-full cursor-pointer rounded-lg border px-3 py-2.5 text-left transition ${
                    tp.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''
                  } ${
                    selected
                      ? 'border-[#2563EB] bg-[#EFF6FF]/60'
                      : 'border-transparent bg-transparent hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[#1E293B]">
                      {tp.name}
                    </span>
                    <button
                      type="button"
                      title={tp.pinned ? '取消置顶' : '置顶事项'}
                      onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                        e.stopPropagation();
                        void onTogglePinTopic(tp);
                      }}
                      className={`shrink-0 cursor-pointer p-0.5 transition ${
                        tp.pinned ? 'text-[#2563EB]' : 'text-[#CBD5E1] hover:text-[#2563EB]'
                      }`}
                    >
                      <Pin className={`h-3 w-3 ${tp.pinned ? 'fill-[#2563EB]' : ''}`} />
                    </button>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                    >
                      {meta.label}
                    </span>
                  </div>
                  {tp.summary ? (
                    <div className="mt-1 truncate text-[11px] text-[#64748B]">{tp.summary}</div>
                  ) : null}
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#64748B] tabular-nums">
                    <span>
                      {tp.leadOwner ? `负责人 ${tp.leadOwner} · ` : ''}
                      {tp.contacts.length > 0 ? `沟通 ${tp.contacts.length} 人 · ` : ''}
                      剩 {tpTodos.length} 项待办
                    </span>
                    <span>更新 {formatShortDate(tp.lastActivityDate)}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Detail */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 sm:p-5 lg:col-span-8">
            {activeSplitTopic ? renderTopicDetail(activeSplitTopic) : null}
          </div>
        </div>
      ) : (
        /* Collapsible Card Flow View */
        <div className="space-y-3">
          {filteredTopics.map((tp: TopicDto) => {
            const expanded: boolean = expandedCardIds.includes(tp.id);
            const tpTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
            const meta = statusMeta(tp.status);
            return (
              <div
                key={tp.id}
                className={`min-w-0 rounded-xl border border-[#E2E8F0] bg-white p-4 transition hover:border-[#CBD5E1] ${
                  tp.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => toggleExpandCard(tp.id)}
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
                  >
                    <span className="mt-0.5 text-[#64748B]">
                      {expanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#1E293B]">{tp.name}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] text-[#64748B]">
                          剩 {tpTodos.length} 项待办
                        </span>
                        <span className="text-[11px] text-[#64748B] tabular-nums">
                          更新 {formatShortDate(tp.lastActivityDate)}
                        </span>
                      </div>
                      {tp.leadOwner || tp.contacts.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                          {tp.leadOwner ? (
                            <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-medium text-[#1E293B]">
                              负责人：{tp.leadOwner}
                            </span>
                          ) : null}
                          {tp.contacts.map((c: TopicContact, idx: number) => (
                            <span
                              key={`${c.role}-${c.name}-${idx}`}
                              className={`rounded border px-1.5 py-0.5 font-medium ${contactRoleBadgeClass(c.role)}`}
                            >
                              {c.role} · {c.name}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      {tp.summary ? (
                        <p className="mt-1 text-xs text-[#475569]">{tp.summary}</p>
                      ) : null}
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      title={tp.pinned ? '取消置顶' : '置顶事项'}
                      onClick={() => void onTogglePinTopic(tp)}
                      className={`inline-flex h-7 cursor-pointer items-center justify-center rounded-md border px-2 transition ${
                        tp.pinned
                          ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
                          : 'border-[#E2E8F0] bg-white text-[#94A3B8] hover:text-[#2563EB]'
                      }`}
                    >
                      <Pin className={`h-3.5 w-3.5 ${tp.pinned ? 'fill-[#2563EB]' : ''}`} />
                    </button>
                    <select
                      aria-label="修改事项状态"
                      value={tp.status}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        void handleChangeTopicStatus(tp, e.target.value as TopicStatus)
                      }
                      className="h-7 cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B]"
                    >
                      <option value="active">推进中</option>
                      <option value="blocked">有卡点</option>
                      <option value="on_hold">已挂起</option>
                      <option value="done">已完结</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => toggleExpandCard(tp.id)}
                      className="h-7 cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-2.5 text-xs text-[#475569] hover:bg-[#F1F5F9]"
                    >
                      {expanded ? '收起' : '展开详情'}
                    </button>
                  </div>
                </div>

                {/* Collapsed Summary Preview */}
                {!expanded ? (
                  <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-[#F1F5F9] pt-2.5 text-xs md:grid-cols-2">
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[#64748B]">最近进度</div>
                      {tp.logs.length > 0 ? (
                        tp.logs.slice(0, 2).map((lg: TopicLogDto) => (
                          <div key={lg.id} className="truncate text-[#334155]">
                            <span className="mr-1.5 text-[11px] text-[#64748B] tabular-nums">
                              {formatShortDate(lg.logDate)}
                            </span>
                            {lg.content}
                          </div>
                        ))
                      ) : (
                        <div className="text-[11px] text-[#94A3B8]">暂无进度记录</div>
                      )}
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[#64748B]">剩余待办</div>
                      {tpTodos.length > 0 ? (
                        tpTodos.slice(0, 2).map((td: RadarItemDto) => (
                          <div key={td.id} className="flex items-center gap-1.5 truncate text-[#334155]">
                            <button
                              type="button"
                              aria-label={`完成 ${td.title}`}
                              onClick={() => void onToggleTodo(td)}
                              className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border border-[#CBD5E1] hover:border-[#2563EB]"
                            />
                            <span className="truncate">{td.title}</span>
                          </div>
                        ))
                      ) : (
                        <div className="text-[11px] text-[#94A3B8]">当前已清零</div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 border-t border-[#E2E8F0] pt-4">
                    {renderTopicDetail(tp)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
