import React, { useEffect, useMemo, useRef, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  CornerDownRight,
  Folder,
  FolderOpen,
  GitMerge,
  GripVertical,
  Image as ImageIcon,
  LayoutList,
  Link2,
  PauseCircle,
  Pencil,
  Pin,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  RadarImageRef,
  RadarItemDto,
  ReorderTopicRequest,
  TopicContact,
  TopicDto,
  TopicLogDto,
  TopicLogSource,
  TopicStatus,
} from '@shared/api.interface';
import { radarApi } from '@/api';
import TopicAiScanModal, { type TopicAiScanDraft } from './TopicAiScanModal';
import TopicContactsEditor, {
  contactRoleBadgeClass,
  mergePendingContact,
} from './TopicContactsEditor';
import { renderRichText } from './textUtils';

type TopicFilterTab = 'ongoing' | 'blocked' | 'on_hold' | 'done' | 'all';
type TopicViewMode = 'split' | 'cards';
type TopicDropPosition = 'before' | 'into' | 'after';
type TopicDragScope = 'split' | 'card' | 'detail-children';

interface TopicDropIndicator {
  targetId: string;
  position: TopicDropPosition;
  scope: TopicDragScope;
}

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
  onOpenCreateTodoForTopic: (topic: TopicDto) => void;
  onAssignTodoTopic: (todoId: string, topicId: string | null) => Promise<void>;
  onOpenImage: (images: RadarImageRef[], index: number, title: string) => void;
  onOpenSuggestModal: () => void;
  onTogglePinTopic: (topic: TopicDto) => Promise<void>;
  onReorderTopic: (payload: ReorderTopicRequest) => Promise<void>;
  onViewModeChange?: (mode: TopicViewMode) => void;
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
  onOpenCreateTodoForTopic,
  onAssignTodoTopic,
  onOpenImage,
  onOpenSuggestModal,
  onTogglePinTopic,
  onReorderTopic,
  onViewModeChange,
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
  const [expandedInheritedTodoTopicIds, setExpandedInheritedTodoTopicIds] = useState<string[]>([]);
  const [copiedReport, setCopiedReport] = useState<boolean>(false);
  const [panelError, setPanelError] = useState<string>('');

  // Create topic form state
  const [showNewTopic, setShowNewTopic] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>('');
  const [newCategory, setNewCategory] = useState<string>(categories[0] || '版本迭代');
  const [newStatus, setNewStatus] = useState<'active' | 'blocked' | 'on_hold'>('active');
  const [newParentId, setNewParentId] = useState<string>('');
  const [newSummary, setNewSummary] = useState<string>('');
  const [newScanPrompt, setNewScanPrompt] = useState<string>('');
  const [newLeadOwner, setNewLeadOwner] = useState<string>('');
  const [newContacts, setNewContacts] = useState<TopicContact[]>([]);
  const newContactPendingRef = useRef<TopicContact | null>(null);
  const [creatingTopic, setCreatingTopic] = useState<boolean>(false);
  const [aiScanDraft, setAiScanDraft] = useState<TopicAiScanDraft | null>(null);

  // View & mobile drilldown state
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list');
  const splitListScrollRef = useRef<HTMLDivElement | null>(null);
  const splitDetailScrollRef = useRef<HTMLDivElement | null>(null);
  // Parent-child folder state
  const [collapsedParents, setCollapsedParents] = useState<Record<string, boolean>>({});
  const [addingChildForId, setAddingChildForId] = useState<string>('');
  const [childName, setChildName] = useState<string>('');
  const [childLeadOwner, setChildLeadOwner] = useState<string>('');
  const [childSummary, setChildSummary] = useState<string>('');
  const [savingChild, setSavingChild] = useState<boolean>(false);
  const [adoptCandidateMap, setAdoptCandidateMap] = useState<Record<string, string>>({});
  const [adoptingParentId, setAdoptingParentId] = useState<string>('');

  // Per-topic inline edit state
  const [editingTopicId, setEditingTopicId] = useState<string>('');
  const [editTopicName, setEditTopicName] = useState<string>('');
  const [editTopicSummary, setEditTopicSummary] = useState<string>('');
  const [editTopicLeadOwner, setEditTopicLeadOwner] = useState<string>('');
  const [editTopicContacts, setEditTopicContacts] = useState<TopicContact[]>([]);
  const editContactPendingRef = useRef<TopicContact | null>(null);
  const [editTopicCategory, setEditTopicCategory] = useState<string>('');
  const [editTopicParentId, setEditTopicParentId] = useState<string>('');
  const [savingTopicEdit, setSavingTopicEdit] = useState<boolean>(false);

  // Merge / Delete confirmation state
  const [mergingTopicId, setMergingTopicId] = useState<string>('');
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [deletingTopicId, setDeletingTopicId] = useState<string>('');

  // Quick todo linking per topic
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

  // Drag-and-drop & mobile sort mode
  const [draggingTopicId, setDraggingTopicId] = useState<string>('');
  const [dropIndicator, setDropIndicator] = useState<TopicDropIndicator | null>(null);
  const [mobileSortMode, setMobileSortMode] = useState<boolean>(false);
  const hoverExpandTimerRef = useRef<number | null>(null);
  const hoverExpandTargetRef = useRef<string>('');
  const draggingScopeRef = useRef<TopicDragScope>('split');
  const autoScrollVelocityRef = useRef<number>(0);
  const autoScrollTargetRef = useRef<HTMLElement | Window | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);

  const todayStr: string = getTodayCnDate();

  const handleChangeViewMode = (mode: TopicViewMode) => {
    setViewMode(mode);
    onViewModeChange?.(mode);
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

  const formalTopicById: Map<string, TopicDto> = useMemo(() => {
    const map = new Map<string, TopicDto>();
    for (const tp of formalTopics) {
      map.set(tp.id, tp);
    }
    return map;
  }, [formalTopics]);

  const topLevelTopics: TopicDto[] = useMemo(() => {
    return formalTopics
      .filter((tp: TopicDto) => !tp.parentId || !formalTopicById.has(tp.parentId))
      .sort((a: TopicDto, b: TopicDto) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  }, [formalTopics, formalTopicById]);

  const childrenByParentId: Map<string, TopicDto[]> = useMemo(() => {
    const map = new Map<string, TopicDto[]>();
    for (const tp of formalTopics) {
      if (tp.parentId && formalTopicById.has(tp.parentId)) {
        const list = map.get(tp.parentId) ?? [];
        list.push(tp);
        map.set(tp.parentId, list);
      }
    }
    for (const [pid, list] of map.entries()) {
      list.sort((a: TopicDto, b: TopicDto) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      map.set(pid, list);
    }
    return map;
  }, [formalTopics, formalTopicById]);

  const topicDisplayLabel = (tp: TopicDto): string => {
    if (tp.parentId && formalTopicById.has(tp.parentId)) {
      return `${formalTopicById.get(tp.parentId)!.name} / ${tp.name}`;
    }
    return tp.name;
  };

  const filteredTree: Array<{
    parent: TopicDto;
    children: TopicDto[];
    allChildrenCount: number;
    parentDirectMatch: boolean;
  }> = useMemo(() => {
    const matchesFilter = (tp: TopicDto): boolean => {
      if (filterTab === 'ongoing') return tp.status === 'active' || tp.status === 'blocked';
      if (filterTab === 'blocked') return tp.status === 'blocked';
      if (filterTab === 'on_hold') return tp.status === 'on_hold';
      if (filterTab === 'done') return tp.status === 'done';
      return true;
    };

    const result: Array<{
      parent: TopicDto;
      children: TopicDto[];
      allChildrenCount: number;
      parentDirectMatch: boolean;
    }> = [];
    for (const parent of topLevelTopics) {
      const allChildren = childrenByParentId.get(parent.id) ?? [];
      const matchedChildren = allChildren.filter(matchesFilter);
      const parentDirectMatch = matchesFilter(parent);
      if (parentDirectMatch || matchedChildren.length > 0) {
        result.push({
          parent,
          children: matchedChildren,
          allChildrenCount: allChildren.length,
          parentDirectMatch,
        });
      }
    }
    return result;
  }, [topLevelTopics, childrenByParentId, filterTab]);

  const filteredTopics: TopicDto[] = useMemo(() => {
    const flat: TopicDto[] = [];
    for (const node of filteredTree) {
      flat.push(node.parent);
      for (const ch of node.children) {
        flat.push(ch);
      }
    }
    return flat;
  }, [filteredTree]);

  const prevSelectedIdRef = useRef<string>('');
  const prevExternalIdRef = useRef<string>(selectedTopicId);
  const mobileListScrollYRef = useRef<number>(0);

  // Open detail automatically on mobile only when selectedTopicId is changed externally (e.g. from Todo/Search jump)
  useEffect(() => {
    if (selectedTopicId && selectedTopicId !== prevExternalIdRef.current) {
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        setMobileView('detail');
      }
    }
    prevExternalIdRef.current = selectedTopicId;
  }, [selectedTopicId]);

  const openMobileTopicDetail = (topicId: string) => {
    prevExternalIdRef.current = topicId;
    const isNarrowViewport = typeof window !== 'undefined' && window.innerWidth < 1024;
    if (isNarrowViewport && mobileView === 'list') {
      mobileListScrollYRef.current = window.scrollY;
    }
    const tp = formalTopicById.get(topicId);
    if (tp?.parentId && collapsedParents[tp.parentId]) {
      setCollapsedParents((prev: Record<string, boolean>) => ({
        ...prev,
        [tp.parentId!]: false,
      }));
    }
    onSelectTopicId(topicId);
    if (isNarrowViewport) {
      setMobileView('detail');
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  const handleMobileBack = () => {
    const isNarrowViewport = typeof window !== 'undefined' && window.innerWidth < 1024;
    const currentParentId = activeSplitTopic?.parentId;
    if (currentParentId && formalTopicById.has(currentParentId)) {
      prevExternalIdRef.current = currentParentId;
      onSelectTopicId(currentParentId);
      if (isNarrowViewport) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    } else {
      setMobileView('list');
      if (isNarrowViewport) {
        const savedY = mobileListScrollYRef.current;
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: savedY, behavior: 'auto' });
        });
      }
    }
  };

  // Keep selectedTopicId aligned with filterTab; only switch tab to 'all' when selectedTopicId itself changed from outside
  useEffect(() => {
    const prevSelectedId: string = prevSelectedIdRef.current;
    const selectionChanged: boolean = Boolean(selectedTopicId && selectedTopicId !== prevSelectedId);
    prevSelectedIdRef.current = selectedTopicId;

    const selectedTp = formalTopicById.get(selectedTopicId);
    if (selectedTp?.parentId && collapsedParents[selectedTp.parentId]) {
      setCollapsedParents((prev: Record<string, boolean>) => ({
        ...prev,
        [selectedTp.parentId!]: false,
      }));
    }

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
      prevExternalIdRef.current = filteredTopics[0].id;
      onSelectTopicId(filteredTopics[0].id);
    }
  }, [filteredTopics, formalTopics, formalTopicById, selectedTopicId, collapsedParents, onSelectTopicId]);

  const activeSplitTopic: TopicDto | null = useMemo(() => {
    if (filteredTopics.length === 0) return null;
    return filteredTopics.find((t: TopicDto) => t.id === selectedTopicId) ?? filteredTopics[0];
  }, [filteredTopics, selectedTopicId]);

  useEffect(() => {
    if (splitDetailScrollRef.current) {
      splitDetailScrollRef.current.scrollTop = 0;
    }
  }, [activeSplitTopic?.id]);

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
        parentId: newParentId || null,
      });
      if (newParentId) {
        setCollapsedParents((prev: Record<string, boolean>) => ({
          ...prev,
          [newParentId]: false,
        }));
      }
      setNewName('');
      setNewParentId('');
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
    setEditTopicParentId(tp.parentId || '');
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
      const hasChildren = (childrenByParentId.get(topicId)?.length ?? 0) > 0;
      await radarApi.updateTopic(topicId, {
        name: cleanName,
        summary: editTopicSummary.trim(),
        leadOwner: editTopicLeadOwner.trim(),
        contacts: mergedContacts,
        category: editTopicCategory || '版本迭代',
        ...(hasChildren ? {} : { parentId: editTopicParentId || null }),
      });
      if (!hasChildren && editTopicParentId) {
        setCollapsedParents((prev: Record<string, boolean>) => ({
          ...prev,
          [editTopicParentId]: false,
        }));
      }
      setEditingTopicId('');
      await onBoardRefresh();
    } catch (err) {
      logger.error('保存事项修改失败', err);
      setPanelError('保存事项修改失败，请重试');
    } finally {
      setSavingTopicEdit(false);
    }
  };

  const handleCreateChildTopic = async (parent: TopicDto) => {
    const cleanName: string = childName.trim();
    if (!cleanName || savingChild) return;
    setSavingChild(true);
    setPanelError('');
    try {
      await radarApi.createTopic({
        name: cleanName,
        category: parent.category || '版本迭代',
        status: 'active',
        leadOwner: childLeadOwner.trim(),
        summary: childSummary.trim(),
        parentId: parent.id,
      });
      setCollapsedParents((prev: Record<string, boolean>) => ({ ...prev, [parent.id]: false }));
      setChildName('');
      setChildLeadOwner('');
      setChildSummary('');
      setAddingChildForId('');
      await onBoardRefresh();
    } catch (err) {
      logger.error('新建子需求失败', err);
      setPanelError('新建子需求失败，请重试');
    } finally {
      setSavingChild(false);
    }
  };

  const handleMoveTopicParent = async (topicId: string, parentId: string | null) => {
    setPanelError('');
    if (parentId) {
      setAdoptingParentId(parentId);
    }
    try {
      await radarApi.updateTopic(topicId, { parentId });
      if (parentId) {
        setCollapsedParents((prev: Record<string, boolean>) => ({ ...prev, [parentId]: false }));
        setAdoptCandidateMap((prev: Record<string, string>) => ({ ...prev, [parentId]: '' }));
      }
      await onBoardRefresh();
    } catch (err) {
      logger.error('调整父事项归属失败', err);
      setPanelError('调整子需求目录失败，请确认目标事项下无已有子需求');
    } finally {
      setAdoptingParentId('');
    }
  };

  const toggleCollapseParent = (parentId: string) => {
    setCollapsedParents((prev: Record<string, boolean>) => ({
      ...prev,
      [parentId]: !prev[parentId],
    }));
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

  const handleCopyReport = async () => {
    if (filteredTree.length === 0) return;
    const formatTopicLines = (
      tp: TopicDto,
      indent: string,
      prefixLabel = '',
      inheritedChildCount = 0,
    ): string[] => {
      const meta = statusMeta(tp.status);
      const tpTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
      const totalCount: number = tpTodos.length + inheritedChildCount;
      const lines: string[] = [`${indent}${prefixLabel}[${meta.label}] ${tp.name}`];
      const subIndent = `${indent}  `;
      if (tp.leadOwner) lines.push(`${subIndent}负责人：${tp.leadOwner}`);
      if (tp.contacts.length > 0) {
        lines.push(`${subIndent}沟通人：${tp.contacts.map((c: TopicContact) => `${c.role}-${c.name}`).join('、')}`);
      } else if (!tp.leadOwner && tp.owners) {
        lines.push(`${subIndent}相关人：${tp.owners}`);
      }
      if (tp.summary) lines.push(`${subIndent}当前阶段：${tp.summary}`);
      if (tp.logs.length > 0) {
        lines.push(`${subIndent}近期进度：`);
        for (const lg of tp.logs.slice(0, 7)) {
          lines.push(`${subIndent}  - ${lg.logDate}：${lg.content}`);
        }
      }
      if (tpTodos.length > 0) {
        const countLabel =
          inheritedChildCount > 0
            ? `直属 ${tpTodos.length}，含子需求共 ${totalCount}`
            : `${tpTodos.length}`;
        lines.push(`${subIndent}剩余待办（${countLabel}）：`);
        for (const td of tpTodos) {
          lines.push(`${subIndent}  - ${td.title}${td.dueDate && td.dueDate !== '待定' ? `（截止 ${td.dueDate}）` : ''}`);
        }
      } else if (inheritedChildCount > 0) {
        lines.push(`${subIndent}剩余待办：继承自子需求共 ${inheritedChildCount} 项（见下方子需求明细）`);
      } else if (prefixLabel === '') {
        lines.push(`${subIndent}剩余待办：无`);
      }
      return lines;
    };

    const blocks: string[] = filteredTree.map((node) => {
      const allChildren: TopicDto[] = childrenByParentId.get(node.parent.id) ?? [];
      const inheritedChildCount: number = allChildren.reduce(
        (acc: number, ch: TopicDto) => acc + (activeTodosByTopic.get(ch.id)?.length ?? 0),
        0,
      );
      const lines: string[] = formatTopicLines(node.parent, '', '', inheritedChildCount);
      if (node.children.length > 0) {
        lines.push(`  子需求明细（${node.children.length}）：`);
        for (const child of node.children) {
          lines.push(...formatTopicLines(child, '    ', '- '));
        }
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

  const toggleInheritedTodosExpand = (id: string) => {
    setExpandedInheritedTodoTopicIds((prev: string[]) =>
      prev.includes(id) ? prev.filter((x: string) => x !== id) : [...prev, id],
    );
  };

  const clearHoverExpandTimer = () => {
    if (hoverExpandTimerRef.current !== null) {
      window.clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
    hoverExpandTargetRef.current = '';
  };

  const stopAutoScroll = () => {
    autoScrollVelocityRef.current = 0;
    autoScrollTargetRef.current = null;
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  };

  const getScrollTargetForDrag = (
    scope: TopicDragScope,
    clientX?: number,
    clientY?: number,
  ): HTMLElement | Window => {
    if (scope === 'split') {
      return splitListScrollRef.current ?? window;
    }
    if (scope === 'detail-children') {
      const detailEl = splitDetailScrollRef.current;
      if (detailEl && detailEl.scrollHeight > detailEl.clientHeight + 2) {
        return detailEl;
      }
      return window;
    }
    if (clientX !== undefined && clientY !== undefined) {
      const listEl = splitListScrollRef.current;
      if (listEl) {
        const r = listEl.getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          return listEl;
        }
      }
    }
    return window;
  };

  const startAutoScrollLoopIfNeeded = () => {
    if (autoScrollRafRef.current !== null || autoScrollVelocityRef.current === 0) return;
    const step = () => {
      const v = autoScrollVelocityRef.current;
      const target = autoScrollTargetRef.current;
      if (v === 0 || !target) {
        autoScrollRafRef.current = null;
        return;
      }
      if (target === window) {
        window.scrollBy(0, v);
      } else if (target instanceof HTMLElement) {
        target.scrollTop += v;
      }
      autoScrollRafRef.current = window.requestAnimationFrame(step);
    };
    autoScrollRafRef.current = window.requestAnimationFrame(step);
  };

  const updateDragAutoScroll = (
    clientY: number,
    scope: TopicDragScope,
    clientX?: number,
  ) => {
    const target = getScrollTargetForDrag(scope, clientX, clientY);
    let topEdge = 0;
    let bottomEdge = typeof window !== 'undefined' ? window.innerHeight : 800;
    const zone = target === window ? 76 : 64;

    if (target instanceof HTMLElement) {
      const rect = target.getBoundingClientRect();
      if (
        clientX !== undefined &&
        scope === 'split' &&
        (clientX < rect.left - 36 || clientX > rect.right + 36)
      ) {
        stopAutoScroll();
        return;
      }
      topEdge = rect.top;
      bottomEdge = rect.bottom;
    }

    let velocity = 0;
    if (clientY < topEdge + zone) {
      const ratio = Math.min(1, Math.max(0, (topEdge + zone - clientY) / zone));
      velocity = -(4 + ratio * 14);
    } else if (clientY > bottomEdge - zone) {
      const ratio = Math.min(1, Math.max(0, (clientY - (bottomEdge - zone)) / zone));
      velocity = 4 + ratio * 14;
    }

    if (velocity === 0) {
      stopAutoScroll();
      return;
    }
    autoScrollVelocityRef.current = velocity;
    autoScrollTargetRef.current = target;
    startAutoScrollLoopIfNeeded();
  };

  const clearDragState = () => {
    clearHoverExpandTimer();
    stopAutoScroll();
    setDraggingTopicId('');
    setDropIndicator(null);
  };

  useEffect(() => {
    return () => {
      if (hoverExpandTimerRef.current !== null) {
        window.clearTimeout(hoverExpandTimerRef.current);
      }
      if (autoScrollRafRef.current !== null) {
        window.cancelAnimationFrame(autoScrollRafRef.current);
      }
    };
  }, []);

  // Enable wheel scrolling & edge auto-scroll seamlessly during native HTML5 drag
  useEffect(() => {
    if (!draggingTopicId) return;

    const handleDragWheel = (e: WheelEvent) => {
      const listEl = splitListScrollRef.current;
      const detailEl = splitDetailScrollRef.current;
      let target: HTMLElement | Window | null = null;

      if (listEl) {
        const r = listEl.getBoundingClientRect();
        if (
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom &&
          listEl.scrollHeight > listEl.clientHeight + 2
        ) {
          target = listEl;
        }
      }
      if (!target && detailEl) {
        const r = detailEl.getBoundingClientRect();
        if (
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom &&
          detailEl.scrollHeight > detailEl.clientHeight + 2
        ) {
          target = detailEl;
        }
      }
      if (!target) {
        target = getScrollTargetForDrag(draggingScopeRef.current, e.clientX, e.clientY);
      }

      if (target === window) {
        e.preventDefault();
        window.scrollBy(0, e.deltaY);
      } else if (target instanceof HTMLElement && target.scrollHeight > target.clientHeight + 2) {
        e.preventDefault();
        target.scrollTop += e.deltaY;
      }
    };

    const handleGlobalDragOver = (e: DragEvent) => {
      e.preventDefault();
      updateDragAutoScroll(e.clientY, draggingScopeRef.current, e.clientX);
    };

    const handleGlobalDragEnd = () => {
      clearDragState();
    };

    window.addEventListener('wheel', handleDragWheel, { passive: false, capture: true });
    window.addEventListener('dragover', handleGlobalDragOver);
    window.addEventListener('dragend', handleGlobalDragEnd);
    window.addEventListener('drop', handleGlobalDragEnd);
    return () => {
      window.removeEventListener('wheel', handleDragWheel, true);
      window.removeEventListener('dragover', handleGlobalDragOver);
      window.removeEventListener('dragend', handleGlobalDragEnd);
      window.removeEventListener('drop', handleGlobalDragEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggingTopicId]);

  const canDropIntoTopic = (sourceId: string, targetId: string): boolean => {
    if (!sourceId || !targetId || sourceId === targetId) return false;
    const sourceTp = formalTopicById.get(sourceId);
    const targetTp = formalTopicById.get(targetId);
    if (!sourceTp || !targetTp) return false;
    // Target must be top-level (enforce 2-level hierarchy)
    if (targetTp.parentId && formalTopicById.has(targetTp.parentId)) return false;
    // Already inside this parent folder: treat as internal reorder/no-op instead of into
    if (sourceTp.parentId === targetId) return false;
    // Source cannot already own child topics
    if ((childrenByParentId.get(sourceId) ?? []).length > 0) return false;
    return true;
  };

  const computeDropPosition = (
    rect: DOMRect,
    clientY: number,
    allowInto: boolean,
  ): TopicDropPosition => {
    const offsetY = clientY - rect.top;
    if (allowInto) {
      const edgeBand = Math.min(44, Math.max(8, rect.height * 0.25));
      if (offsetY < edgeBand) return 'before';
      if (offsetY > rect.height - edgeBand) return 'after';
      return 'into';
    }
    return offsetY < rect.height * 0.5 ? 'before' : 'after';
  };

  const resolvePinnedAfterMove = (
    sourceTp: TopicDto,
    orderedList: TopicDto[],
    insertIdx: number,
  ): boolean | undefined => {
    const prevSibling = insertIdx > 0 ? orderedList[insertIdx - 1] : undefined;
    const nextSibling = insertIdx < orderedList.length - 1 ? orderedList[insertIdx + 1] : undefined;
    let nextPinned = sourceTp.pinned;
    if (nextSibling?.pinned) {
      nextPinned = true;
    } else if (prevSibling && !prevSibling.pinned) {
      nextPinned = false;
    } else if (!sourceTp.pinned && prevSibling?.pinned && (!nextSibling || !nextSibling.pinned)) {
      // Placed right after the last pinned item: keep unpinned unless dragged above a pinned one
      nextPinned = false;
    }
    return nextPinned !== sourceTp.pinned ? nextPinned : undefined;
  };

  const executeTopicDrop = async (
    sourceId: string,
    targetId: string,
    position: TopicDropPosition,
    scope: TopicDragScope,
  ) => {
    clearDragState();
    if (!sourceId || !targetId || sourceId === targetId) return;
    const sourceTp = formalTopicById.get(sourceId);
    const targetTp = formalTopicById.get(targetId);
    if (!sourceTp || !targetTp) return;

    const sourceHasChildren = (childrenByParentId.get(sourceId) ?? []).length > 0;

    if (position === 'into') {
      if (!canDropIntoTopic(sourceId, targetId)) return;
      const existingVisibleChildren =
        filteredTree.find((n) => n.parent.id === targetId)?.children ??
        childrenByParentId.get(targetId) ??
        [];
      const nextChildIds = [
        ...existingVisibleChildren.filter((c) => c.id !== sourceId).map((c) => c.id),
        sourceId,
      ];
      setCollapsedParents((prev: Record<string, boolean>) => ({
        ...prev,
        [targetId]: false,
      }));
      await onReorderTopic({
        topicId: sourceId,
        parentId: targetId,
        orderedIds: nextChildIds,
      });
      return;
    }

    // 'before' or 'after' relative to targetId
    const targetParentId =
      targetTp.parentId && formalTopicById.has(targetTp.parentId) ? targetTp.parentId : null;

    if (scope === 'detail-children') {
      const parentIdForChildren = targetParentId ?? sourceTp.parentId ?? null;
      if (!parentIdForChildren) return;
      const allSiblings = childrenByParentId.get(parentIdForChildren) ?? [];
      const baseList = allSiblings.filter((c) => c.id !== sourceId);
      const tIdx = baseList.findIndex((c) => c.id === targetId);
      if (tIdx === -1) return;
      const insertIdx = position === 'before' ? tIdx : tIdx + 1;
      const nextList = [...baseList];
      nextList.splice(insertIdx, 0, sourceTp);
      const pinnedPatch = resolvePinnedAfterMove(sourceTp, nextList, insertIdx);
      await onReorderTopic({
        topicId: sourceId,
        parentId: parentIdForChildren,
        orderedIds: nextList.map((c) => c.id),
        ...(pinnedPatch !== undefined ? { pinned: pinnedPatch } : {}),
      });
      return;
    }

    if (targetParentId) {
      if (sourceHasChildren) {
        setPanelError('带有子需求的父事项不支持直接拖入其他文件夹内，请先移出子需求');
        return;
      }
      const visibleSiblings =
        filteredTree.find((n) => n.parent.id === targetParentId)?.children ??
        childrenByParentId.get(targetParentId) ??
        [];
      const baseList = visibleSiblings.filter((c) => c.id !== sourceId);
      const tIdx = baseList.findIndex((c) => c.id === targetId);
      if (tIdx === -1) return;
      const insertIdx = position === 'before' ? tIdx : tIdx + 1;
      const nextList = [...baseList];
      nextList.splice(insertIdx, 0, sourceTp);
      const pinnedPatch = resolvePinnedAfterMove(sourceTp, nextList, insertIdx);
      setCollapsedParents((prev: Record<string, boolean>) => ({
        ...prev,
        [targetParentId]: false,
      }));
      await onReorderTopic({
        topicId: sourceId,
        parentId: targetParentId,
        orderedIds: nextList.map((c) => c.id),
        ...(pinnedPatch !== undefined ? { pinned: pinnedPatch } : {}),
      });
      return;
    }

    // Target is top-level
    const visibleRoots = filteredTree.map((n) => n.parent).filter((p) => p.id !== sourceId);
    const tIdx = visibleRoots.findIndex((p) => p.id === targetId);
    if (tIdx === -1) return;
    const insertIdx = position === 'before' ? tIdx : tIdx + 1;
    const nextList = [...visibleRoots];
    nextList.splice(insertIdx, 0, sourceTp);
    const pinnedPatch = resolvePinnedAfterMove(sourceTp, nextList, insertIdx);
    await onReorderTopic({
      topicId: sourceId,
      parentId: null,
      orderedIds: nextList.map((p) => p.id),
      ...(pinnedPatch !== undefined ? { pinned: pinnedPatch } : {}),
    });
  };

  const handleMoveTopicByOffset = async (
    list: TopicDto[],
    index: number,
    delta: -1 | 1,
    parentId: string | null,
  ) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= list.length) return;
    const movedTopic = list[index];
    const nextList = [...list];
    nextList.splice(index, 1);
    nextList.splice(nextIndex, 0, movedTopic);
    const pinnedPatch = resolvePinnedAfterMove(movedTopic, nextList, nextIndex);
    await onReorderTopic({
      topicId: movedTopic.id,
      parentId,
      orderedIds: nextList.map((t) => t.id),
      ...(pinnedPatch !== undefined ? { pinned: pinnedPatch } : {}),
    });
  };

  const handleTopicDragStart = (
    e: React.DragEvent<HTMLElement>,
    topicId: string,
    scope: TopicDragScope = 'split',
  ) => {
    const el = e.target as HTMLElement | null;
    if (
      el &&
      el.closest('input, textarea, select, option, a, button:not([data-drag-trigger="true"]), [data-no-drag="true"]')
    ) {
      e.preventDefault();
      return;
    }
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', topicId);
    } catch {
      // Ignore synthetic drag environments
    }
    draggingScopeRef.current = scope;
    setDraggingTopicId(topicId);
  };

  const handleTopicDragOver = (
    e: React.DragEvent<HTMLElement>,
    targetTp: TopicDto,
    scope: TopicDragScope,
  ) => {
    if (!draggingTopicId || draggingTopicId === targetTp.id) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    updateDragAutoScroll(e.clientY, scope, e.clientX);
    const allowInto = scope !== 'detail-children' && canDropIntoTopic(draggingTopicId, targetTp.id);
    const position = computeDropPosition(
      e.currentTarget.getBoundingClientRect(),
      e.clientY,
      allowInto,
    );

    if (
      scope === 'split' &&
      position === 'into' &&
      (childrenByParentId.get(targetTp.id) ?? []).length > 0 &&
      collapsedParents[targetTp.id]
    ) {
      if (hoverExpandTargetRef.current !== targetTp.id) {
        clearHoverExpandTimer();
        hoverExpandTargetRef.current = targetTp.id;
        hoverExpandTimerRef.current = window.setTimeout(() => {
          setCollapsedParents((prev: Record<string, boolean>) => ({
            ...prev,
            [targetTp.id]: false,
          }));
          hoverExpandTimerRef.current = null;
          hoverExpandTargetRef.current = '';
        }, 450);
      }
    } else if (hoverExpandTargetRef.current === targetTp.id) {
      clearHoverExpandTimer();
    }

    setDropIndicator((prev) =>
      prev &&
      prev.targetId === targetTp.id &&
      prev.position === position &&
      prev.scope === scope
        ? prev
        : { targetId: targetTp.id, position, scope },
    );
  };

  const handleTopicDrop = (
    e: React.DragEvent<HTMLElement>,
    targetTp: TopicDto,
    scope: TopicDragScope,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const sourceId =
      draggingTopicId ||
      (() => {
        try {
          return e.dataTransfer.getData('text/plain');
        } catch {
          return '';
        }
      })();
    if (!sourceId || sourceId === targetTp.id) {
      clearDragState();
      return;
    }
    const allowInto = scope !== 'detail-children' && canDropIntoTopic(sourceId, targetTp.id);
    const position =
      dropIndicator?.targetId === targetTp.id && dropIndicator.scope === scope
        ? dropIndicator.position
        : computeDropPosition(e.currentTarget.getBoundingClientRect(), e.clientY, allowInto);
    void executeTopicDrop(sourceId, targetTp.id, position, scope);
  };

  const renderDropOverlay = (
    topicId: string,
    scope: TopicDragScope,
  ): React.ReactNode => {
    if (!dropIndicator || dropIndicator.targetId !== topicId || dropIndicator.scope !== scope) {
      return null;
    }
    if (dropIndicator.position === 'before') {
      return (
        <div className="pointer-events-none absolute -top-[2px] right-1 left-1 z-20 h-[2px] rounded-full bg-[#2563EB]">
          <span className="absolute -top-[3px] -left-1 h-2 w-2 rounded-full bg-[#2563EB]" />
        </div>
      );
    }
    if (dropIndicator.position === 'after') {
      return (
        <div className="pointer-events-none absolute right-1 -bottom-[2px] left-1 z-20 h-[2px] rounded-full bg-[#2563EB]">
          <span className="absolute -top-[3px] -left-1 h-2 w-2 rounded-full bg-[#2563EB]" />
        </div>
      );
    }
    return (
      <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-end rounded-lg pr-2.5 ring-2 ring-[#2563EB] bg-[#EFF6FF]/45">
        <span className="rounded bg-[#2563EB] px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs">
          放入子文件夹
        </span>
      </div>
    );
  };

  const renderTopicDetail = (tp: TopicDto, hideHeaderInCard = false, inCardMode = false) => {
    const tpParent: TopicDto | undefined = tp.parentId ? formalTopicById.get(tp.parentId) : undefined;
    const tpChildren: TopicDto[] = childrenByParentId.get(tp.id) ?? [];
    const hasChildren: boolean = tpChildren.length > 0;
    const directTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
    const inheritedTodoEntries: Array<{ todo: RadarItemDto; fromChild: TopicDto }> = !tpParent
      ? tpChildren.flatMap((child: TopicDto) =>
          (activeTodosByTopic.get(child.id) ?? []).map((todo: RadarItemDto) => ({
            todo,
            fromChild: child,
          })),
        )
      : [];
    const tpTodoEntries: Array<{ todo: RadarItemDto; fromChild: TopicDto | null }> = [
      ...directTodos.map((todo: RadarItemDto) => ({ todo, fromChild: null as TopicDto | null })),
      ...inheritedTodoEntries,
    ];
    const directHoldTodos: RadarItemDto[] = onHoldTodosByTopic.get(tp.id) ?? [];
    const inheritedHoldEntries: Array<{ todo: RadarItemDto; fromChild: TopicDto }> = !tpParent
      ? tpChildren.flatMap((child: TopicDto) =>
          (onHoldTodosByTopic.get(child.id) ?? []).map((todo: RadarItemDto) => ({
            todo,
            fromChild: child,
          })),
        )
      : [];
    const tpHoldEntries: Array<{ todo: RadarItemDto; fromChild: TopicDto | null }> = [
      ...directHoldTodos.map((todo: RadarItemDto) => ({
        todo,
        fromChild: null as TopicDto | null,
      })),
      ...inheritedHoldEntries,
    ];
    const parentDirectTodos: RadarItemDto[] = tpParent
      ? activeTodosByTopic.get(tpParent.id) ?? []
      : [];
    const showHoldTodos: boolean = expandedHoldTodoTopicIds.includes(tp.id);
    const otherFormalTopics: TopicDto[] = formalTopics.filter((x: TopicDto) => x.id !== tp.id);
    const meta = statusMeta(tp.status);
    const isEditingThis: boolean = editingTopicId === tp.id;
    const isMergingThis: boolean = mergingTopicId === tp.id;
    const isDeletingThis: boolean = deletingTopicId === tp.id;
    const selectedLinkTodoId: string = linkTodoSelectMap[tp.id] ?? '';
    const adoptableTopics: TopicDto[] = !tpParent
      ? topLevelTopics.filter(
          (x: TopicDto) => x.id !== tp.id && (childrenByParentId.get(x.id)?.length ?? 0) === 0,
        )
      : [];
    const selectedAdoptId: string = adoptCandidateMap[tp.id] ?? '';
    const isAddingChild: boolean = addingChildForId === tp.id;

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
        {!hideHeaderInCard || isEditingThis || isMergingThis || isDeletingThis ? (
          <div className={hideHeaderInCard ? 'space-y-2.5' : 'border-b border-[#E2E8F0] pb-3.5'}>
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
                  <label className="mb-1 block font-medium text-[#475569]">
                    所属父事项（按需求分子文件夹）
                  </label>
                  {hasChildren ? (
                    <div className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] text-[#64748B]">
                      当前事项下已包含 {tpChildren.length} 个子需求文件夹，不支持再嵌套到其他父事项（目前支持两级目录）。
                    </div>
                  ) : (
                    <select
                      value={editTopicParentId}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        setEditTopicParentId(e.target.value)
                      }
                      className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    >
                      <option value="">无（作为独立顶级事项）</option>
                      {topLevelTopics
                        .filter((x: TopicDto) => x.id !== tp.id)
                        .map((pt: TopicDto) => (
                          <option key={pt.id} value={pt.id}>
                            放入文件夹：{pt.name}（{pt.category}）
                          </option>
                        ))}
                    </select>
                  )}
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
                  <textarea
                    rows={3}
                    maxLength={1000}
                    value={editTopicSummary}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setEditTopicSummary(e.target.value)
                    }
                    placeholder="分点描述目前推进到哪一步、关键结论与卡点（支持换行）"
                    className="w-full resize-y rounded-md border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB]"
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
                {!hideHeaderInCard && tpParent ? (
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-[11px] text-[#64748B]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Folder className="h-3.5 w-3.5 text-[#2563EB]" />
                      <span>所属父事项：</span>
                      <button
                        type="button"
                        onClick={() => onSelectTopicId(tpParent.id)}
                        className="cursor-pointer font-medium text-[#2563EB] hover:underline"
                      >
                        {tpParent.name}
                      </button>
                      <span>/</span>
                      <span className="font-medium text-[#1E293B]">{tp.name}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleMoveTopicParent(tp.id, null)}
                      className="cursor-pointer text-[11px] text-[#64748B] hover:text-[#1E293B] hover:underline"
                    >
                      移出文件夹
                    </button>
                  </div>
                ) : null}
                {!hideHeaderInCard ? (
                  <>
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        {!tpParent && hasChildren ? (
                          <FolderOpen className="h-4 w-4 shrink-0 text-[#2563EB]" />
                        ) : null}
                        <h3 className="text-base font-semibold text-[#1E293B] break-words [overflow-wrap:anywhere]">
                          {tp.name}
                        </h3>
                        <span
                          className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] text-[#64748B]">
                          {tp.category}
                        </span>
                      </div>

                      <div className="flex max-w-full flex-wrap items-center gap-1.5">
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
                          onClick={() =>
                            setAiScanDraft({
                              topicId: tp.id,
                              name: tp.name,
                              category: tp.category || '版本迭代',
                              parentId: tp.parentId,
                              parentName: tpParent?.name || '',
                              scanPrompt: '',
                              autoStart: false,
                            })
                          }
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-2 text-xs font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                        >
                          <Sparkles className="h-3 w-3" />
                          AI 扫描关联
                        </button>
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

                    {tp.summary ? (
                      <p className="mt-2.5 min-w-0 whitespace-pre-line text-xs leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere]">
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
                  </>
                ) : null}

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
                          {topicDisplayLabel(ot)}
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

        {/* Child Requirements Folder Section (only for top-level topics) */}
        {!tpParent ? (
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC]/70 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <FolderOpen className="h-3.5 w-3.5 text-[#2563EB]" />
                <h4 className="text-xs font-semibold text-[#1E293B]">
                  子需求文件夹 ({tpChildren.length})
                </h4>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {adoptableTopics.length > 0 ? (
                  <div className="inline-flex min-w-0 max-w-full items-center gap-1">
                    <select
                      value={selectedAdoptId}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                        setAdoptCandidateMap((prev: Record<string, string>) => ({
                          ...prev,
                          [tp.id]: e.target.value,
                        }))
                      }
                      className="h-7 min-w-0 max-w-full rounded-md border border-[#E2E8F0] bg-white px-2 text-[11px] text-[#475569] outline-none focus:border-[#2563EB] sm:max-w-[170px]"
                    >
                      <option value="">移入已有事项...</option>
                      {adoptableTopics.map((cand: TopicDto) => (
                        <option key={cand.id} value={cand.id}>
                          {cand.name}
                        </option>
                      ))}
                    </select>
                    {selectedAdoptId ? (
                      <button
                        type="button"
                        disabled={adoptingParentId === tp.id}
                        onClick={() => void handleMoveTopicParent(selectedAdoptId, tp.id)}
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-[#EFF6FF] px-2 text-[11px] font-medium text-[#2563EB] hover:bg-[#DBEAFE] disabled:opacity-50"
                      >
                        移入
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setAddingChildForId(isAddingChild ? '' : tp.id);
                    setChildName('');
                    setChildLeadOwner('');
                    setChildSummary('');
                  }}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-[11px] font-medium text-[#1E293B] hover:bg-[#F1F5F9]"
                >
                  <Plus className="h-3 w-3" />
                  新建子需求
                </button>
              </div>
            </div>

            {isAddingChild ? (
              <div className="mb-2.5 space-y-2 rounded-md border border-[#CBD5E1] bg-white p-2.5 text-xs">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <input
                    type="text"
                    maxLength={120}
                    value={childName}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setChildName(e.target.value)}
                    onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                      if (e.key === 'Enter') void handleCreateChildTopic(tp);
                    }}
                    placeholder="子需求名称（如 派单规则优化 / 会员弹窗改版）"
                    className="h-7 rounded border border-[#CBD5E1] px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-7"
                  />
                  <input
                    type="text"
                    maxLength={120}
                    value={childLeadOwner}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setChildLeadOwner(e.target.value)
                    }
                    placeholder="负责人（可选）"
                    className="h-7 rounded border border-[#CBD5E1] px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-5"
                  />
                </div>
                <div className="space-y-2">
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={childSummary}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setChildSummary(e.target.value)
                    }
                    placeholder="当前进展或目标（可选，支持换行；用于 AI 扫描时也可填扫描要求）"
                    className="w-full resize-y rounded border border-[#CBD5E1] px-2.5 py-1.5 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB]"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={savingChild || !childName.trim()}
                      onClick={() => void handleCreateChildTopic(tp)}
                      className="h-7 cursor-pointer rounded bg-[#2563EB] px-2.5 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                    >
                      {savingChild ? '保存中...' : '保存子需求'}
                    </button>
                    <button
                      type="button"
                      disabled={!childName.trim()}
                      onClick={() =>
                        setAiScanDraft({
                          topicId: null,
                          name: childName.trim(),
                          category: tp.category || '版本迭代',
                          parentId: tp.id,
                          parentName: tp.name,
                          scanPrompt: childSummary.trim(),
                          autoStart: true,
                        })
                      }
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 text-xs font-medium text-[#2563EB] hover:bg-[#DBEAFE] disabled:opacity-50"
                    >
                      <Sparkles className="h-3 w-3" />
                      AI 扫描并预览
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddingChildForId('')}
                      className="h-7 cursor-pointer rounded border border-[#E2E8F0] bg-white px-2 text-xs text-[#64748B]"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {tpChildren.length === 0 ? (
              <div className="rounded border border-dashed border-[#CBD5E1] bg-white px-3 py-2 text-[11px] text-[#64748B]">
                暂无子需求文件夹，可将大型版本拆分为多个子需求，分别跟踪负责人、每日进展与待办。
              </div>
            ) : (
              <div className="space-y-2">
                {tpChildren.map((child: TopicDto, childIdx: number) => {
                  const childMeta = statusMeta(child.status);
                  const childTodosCount = (activeTodosByTopic.get(child.id) ?? []).length;
                  const latestChildLog = child.logs[0]?.content || child.summary;
                  const isChildExpanded = inCardMode && expandedCardIds.includes(child.id);
                  const isEditingChild = editingTopicId === child.id;
                  const isMergingChild = mergingTopicId === child.id;
                  const isDeletingChild = deletingTopicId === child.id;
                  const otherChildTopics = formalTopics.filter((x: TopicDto) => x.id !== child.id);
                  const canDragChild = !isEditingChild && !isMergingChild && !isDeletingChild;

                  return (
                    <div
                      key={child.id}
                      draggable={canDragChild}
                      onDragStart={(e: React.DragEvent<HTMLDivElement>) =>
                        handleTopicDragStart(e, child.id, 'detail-children')
                      }
                      onDragOver={(e: React.DragEvent<HTMLDivElement>) =>
                        handleTopicDragOver(e, child, 'detail-children')
                      }
                      onDragLeave={(e: React.DragEvent<HTMLDivElement>) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setDropIndicator((prev) =>
                            prev?.targetId === child.id && prev.scope === 'detail-children'
                              ? null
                              : prev,
                          );
                        }
                      }}
                      onDrop={(e: React.DragEvent<HTMLDivElement>) =>
                        handleTopicDrop(e, child, 'detail-children')
                      }
                      onDragEnd={clearDragState}
                      className={`group/child relative rounded-md border bg-white transition ${
                        draggingTopicId === child.id ? 'opacity-45' : ''
                      } ${
                        isChildExpanded
                          ? 'border-[#BFDBFE] shadow-xs'
                          : 'border-[#E2E8F0] hover:border-[#BFDBFE] hover:bg-[#EFF6FF]/40'
                      }`}
                    >
                      {renderDropOverlay(child.id, 'detail-children')}
                      <div
                        onClick={() =>
                          inCardMode ? toggleExpandCard(child.id) : openMobileTopicDetail(child.id)
                        }
                        className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {canDragChild ? (
                              <span
                                title="上下拖拽调整子需求顺序"
                                className="hidden shrink-0 cursor-grab text-[#CBD5E1] transition group-hover/child:text-[#64748B] lg:inline-flex"
                              >
                                <GripVertical className="h-3.5 w-3.5" />
                              </span>
                            ) : null}
                            {inCardMode ? (
                              isChildExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
                              )
                            ) : (
                              <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
                            )}
                            <span className="truncate text-xs font-semibold text-[#1E293B]">
                              {child.name}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${childMeta.badgeClass}`}
                            >
                              {childMeta.label}
                            </span>
                            {child.leadOwner ? (
                              <span className="text-[11px] text-[#64748B]">
                                负责人：{child.leadOwner}
                              </span>
                            ) : null}
                            <span className="text-[11px] text-[#64748B] tabular-nums">
                              剩 {childTodosCount} 项待办
                            </span>
                          </div>
                          {!isChildExpanded && latestChildLog ? (
                            <div className="mt-0.5 truncate pl-5 text-[11px] text-[#64748B]">
                              {latestChildLog}
                            </div>
                          ) : null}
                        </div>
                        <div
                          onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
                          className="flex shrink-0 flex-wrap items-center gap-1.5"
                        >
                          {inCardMode && isChildExpanded ? (
                            <>
                              <button
                                type="button"
                                title={child.pinned ? '取消置顶' : '置顶事项'}
                                onClick={() => void onTogglePinTopic(child)}
                                className={`inline-flex h-6 cursor-pointer items-center justify-center rounded border px-1.5 transition ${
                                  child.pinned
                                    ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
                                    : 'border-[#E2E8F0] bg-white text-[#94A3B8] hover:text-[#2563EB]'
                                }`}
                              >
                                <Pin
                                  className={`h-3 w-3 ${child.pinned ? 'fill-[#2563EB]' : ''}`}
                                />
                              </button>
                              <select
                                aria-label="修改子需求状态"
                                value={child.status}
                                onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                                  void handleChangeTopicStatus(child, e.target.value as TopicStatus)
                                }
                                className="h-6 cursor-pointer rounded border border-[#E2E8F0] bg-white px-1.5 text-[11px] text-[#1E293B]"
                              >
                                <option value="active">推进中</option>
                                <option value="blocked">有卡点</option>
                                <option value="on_hold">已挂起</option>
                                <option value="done">已完结</option>
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  setAiScanDraft({
                                    topicId: child.id,
                                    name: child.name,
                                    category: child.category || '版本迭代',
                                    parentId: child.parentId,
                                    parentName: tp.name,
                                    scanPrompt: '',
                                    autoStart: false,
                                  })
                                }
                                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 text-[11px] font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                              >
                                <Sparkles className="h-3 w-3" />
                                AI 扫描
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStartEditTopic(child)}
                                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-[#E2E8F0] bg-white px-1.5 text-[11px] text-[#475569] hover:bg-[#F1F5F9]"
                              >
                                <Pencil className="h-3 w-3" />
                                编辑
                              </button>
                              {otherChildTopics.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMergingTopicId(isMergingChild ? '' : child.id);
                                    setMergeTargetId(otherChildTopics[0].id);
                                    setDeletingTopicId('');
                                  }}
                                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-[#E2E8F0] bg-white px-1.5 text-[11px] text-[#475569] hover:bg-[#F1F5F9]"
                                >
                                  <GitMerge className="h-3 w-3" />
                                  合并
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => {
                                  setDeletingTopicId(isDeletingChild ? '' : child.id);
                                  setMergingTopicId('');
                                }}
                                className="inline-flex h-6 cursor-pointer items-center rounded border border-[#E2E8F0] bg-white px-1.5 text-[11px] text-[#64748B] hover:border-[#FECACA] hover:text-[#DC2626]"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </>
                          ) : (
                            <span className="text-[11px] text-[#94A3B8] tabular-nums">
                              {formatShortDate(child.lastActivityDate)}
                            </span>
                          )}
                          {tpChildren.length > 1 ? (
                            <div className="inline-flex items-center gap-0.5 lg:hidden">
                              <button
                                type="button"
                                disabled={childIdx === 0}
                                aria-label="上移子需求"
                                onClick={() =>
                                  void handleMoveTopicByOffset(tpChildren, childIdx, -1, tp.id)
                                }
                                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] disabled:opacity-35"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={childIdx === tpChildren.length - 1}
                                aria-label="下移子需求"
                                onClick={() =>
                                  void handleMoveTopicByOffset(tpChildren, childIdx, 1, tp.id)
                                }
                                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] disabled:opacity-35"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                            </div>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void handleMoveTopicParent(child.id, null)}
                            title="将此子需求移出为独立顶级事项"
                            className="cursor-pointer rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 text-[11px] text-[#64748B] hover:bg-white hover:text-[#1E293B]"
                          >
                            移出
                          </button>
                          {inCardMode ? (
                            <button
                              type="button"
                              onClick={() => toggleExpandCard(child.id)}
                              className="cursor-pointer rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] text-[#475569] hover:bg-[#F1F5F9]"
                            >
                              {isChildExpanded ? '收起' : '展开'}
                            </button>
                          ) : (
                            <ChevronRight
                              onClick={() => openMobileTopicDetail(child.id)}
                              className="h-3.5 w-3.5 shrink-0 cursor-pointer text-[#94A3B8]"
                            />
                          )}
                        </div>
                      </div>

                      {inCardMode && isChildExpanded ? (
                        <div className="space-y-3 border-t border-[#E2E8F0] bg-[#F8FAFC]/40 p-3">
                          {!isEditingChild ? (
                            <>
                              {child.summary ? (
                                <p className="whitespace-pre-line text-xs leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere]">
                                  {renderRichText(child.summary, { toLingxiUrl, shouldOpenBlank })}
                                </p>
                              ) : null}
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#64748B]">
                                {child.leadOwner ? (
                                  <span className="rounded border border-[#E2E8F0] bg-white px-1.5 py-0.5 font-medium text-[#1E293B]">
                                    负责人：{child.leadOwner}
                                  </span>
                                ) : null}
                                {child.contacts.length > 0 ? (
                                  child.contacts.map((c: TopicContact, idx: number) => (
                                    <span
                                      key={`${c.role}-${c.name}-${idx}`}
                                      className={`rounded border px-1.5 py-0.5 font-medium ${contactRoleBadgeClass(c.role)}`}
                                    >
                                      {c.role} · {c.name}
                                    </span>
                                  ))
                                ) : !child.leadOwner && child.owners ? (
                                  <span>相关人：{child.owners}</span>
                                ) : null}
                                <span>最近更新：{child.lastActivityDate || '暂无'}</span>
                              </div>
                            </>
                          ) : null}
                          {renderTopicDetail(child, true, true)}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {/* Remaining Todos Section */}
        <div>
          <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="text-xs font-semibold text-[#1E293B]">
                当前剩余待办 ({tpTodoEntries.length})
              </h4>
              {inheritedTodoEntries.length > 0 ? (
                <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] font-medium text-[#4338CA] tabular-nums">
                  含子需求 {inheritedTodoEntries.length} 项
                </span>
              ) : null}
            </div>
            <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 sm:w-auto">
              {parentDirectTodos.length > 0 || unlinkedActiveTodos.length > 0 ? (
                <div className="flex min-w-0 flex-1 items-center gap-1 sm:flex-none">
                  <select
                    value={selectedLinkTodoId}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      setLinkTodoSelectMap((prev: Record<string, string>) => ({
                        ...prev,
                        [tp.id]: e.target.value,
                      }))
                    }
                    className="h-7 min-w-0 flex-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-[11px] text-[#475569] outline-none focus:border-[#2563EB] sm:w-auto sm:flex-none sm:max-w-[230px]"
                  >
                    <option value="">关联现有待办...</option>
                    {tpParent && parentDirectTodos.length > 0 ? (
                      <optgroup label={`主需求「${tpParent.name}」的待办（关联后主需求仍自动继承）`}>
                        {parentDirectTodos.map((td: RadarItemDto) => (
                          <option key={td.id} value={td.id}>
                            [主需求] {td.title.slice(0, 32)}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {unlinkedActiveTodos.length > 0 ? (
                      tpParent && parentDirectTodos.length > 0 ? (
                        <optgroup label="未关联事项的待办">
                          {unlinkedActiveTodos.map((td: RadarItemDto) => (
                            <option key={td.id} value={td.id}>
                              [{td.category}] {td.title.slice(0, 30)}
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        unlinkedActiveTodos.map((td: RadarItemDto) => (
                          <option key={td.id} value={td.id}>
                            [{td.category}] {td.title.slice(0, 30)}
                          </option>
                        ))
                      )
                    ) : null}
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
                onClick={() => onOpenCreateTodoForTopic(tp)}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-[11px] font-medium text-[#1E293B] hover:bg-[#F1F5F9]"
              >
                <Plus className="h-3 w-3" />
                加待办
              </button>
            </div>
          </div>

          {tpTodoEntries.length === 0 ? (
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
            <>
              {directTodos.length > 0 ? (
                <ul className="divide-y divide-[#F1F5F9] rounded-lg border border-[#E2E8F0] bg-white">
                  {directTodos.map((td: RadarItemDto) => {
                    const srcUrl: string = toLingxiUrl(td.sourceUrl);
                    return (
                      <li key={td.id} className="flex items-start gap-2.5 px-3 py-2.5 text-xs">
                        <button
                          type="button"
                          aria-label={`完成 ${td.title}`}
                          onClick={() => void onToggleTodo(td)}
                          className="mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border border-[#CBD5E1] bg-white transition hover:border-[#2563EB]"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="min-w-0">
                            <span className="whitespace-pre-line font-medium leading-snug text-[#1E293B] break-words [overflow-wrap:anywhere]">
                              {td.title}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] text-[#64748B]">
                            {td.dueDate && td.dueDate !== '待定' ? (
                              <span className="shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.5 tabular-nums">
                                截止 {td.dueDate}
                              </span>
                            ) : null}
                            {!tpParent && hasChildren ? (
                              <select
                                aria-label="归入子需求"
                                value=""
                                onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                                  const childId = e.target.value;
                                  if (childId) {
                                    void onAssignTodoTopic(td.id, childId);
                                  }
                                }}
                                className="h-5 max-w-[140px] cursor-pointer rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 text-[10px] text-[#475569] outline-none hover:border-[#2563EB] focus:border-[#2563EB]"
                              >
                                <option value="">归入子需求...</option>
                                {tpChildren.map((ch: TopicDto) => (
                                  <option key={ch.id} value={ch.id}>
                                    {ch.name}
                                  </option>
                                ))}
                              </select>
                            ) : null}
                            {srcUrl ? (
                              <a
                                href={srcUrl}
                                target={shouldOpenBlank(td.sourceUrl) ? '_blank' : '_self'}
                                rel="noopener noreferrer"
                                className="shrink-0 text-[#2563EB] hover:underline"
                              >
                                来源
                              </a>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => onEditTodo(td)}
                              className="shrink-0 cursor-pointer hover:text-[#1E293B]"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              title="暂时挂起（不归档，稍后处理）"
                              onClick={() => void onToggleHoldTodo(td)}
                              className="shrink-0 cursor-pointer text-[#B45309] hover:underline"
                            >
                              挂起
                            </button>
                            <button
                              type="button"
                              title="从本事项解绑"
                              onClick={() => void onAssignTodoTopic(td.id, null)}
                              className="shrink-0 cursor-pointer text-[#94A3B8] hover:text-[#DC2626]"
                            >
                              解绑
                            </button>
                          </div>
                          {td.askWho && td.askWho !== '暂无需追问' ? (
                            <div className="whitespace-pre-line text-[11px] text-[#64748B] break-words [overflow-wrap:anywhere]">
                              需确认：{td.askWho}
                            </div>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs text-[#64748B]">
                  当前待办均已归入下方各子需求（共 {inheritedTodoEntries.length} 项），展开对应子需求即可查看。
                </div>
              )}

              {inheritedTodoEntries.length > 0 ? (
                <div className="mt-2 rounded-md border border-[#E0E7FF] bg-[#F8FAFC] px-3 py-2 text-xs">
                  <button
                    type="button"
                    onClick={() => toggleInheritedTodosExpand(tp.id)}
                    className="flex w-full cursor-pointer items-center justify-between text-left font-medium text-[#4338CA]"
                  >
                    <span>
                      子需求待办汇总（共 {inheritedTodoEntries.length} 项，已在各子需求内展示）
                    </span>
                    <span>
                      {expandedInheritedTodoTopicIds.includes(tp.id) ? '收起' : '展开汇总'}
                    </span>
                  </button>
                  {expandedInheritedTodoTopicIds.includes(tp.id) ? (
                    <ul className="mt-2 divide-y divide-[#E2E8F0]/70 rounded border border-[#E2E8F0] bg-white">
                      {inheritedTodoEntries.map(({ todo: td, fromChild }) => {
                        const srcUrl: string = toLingxiUrl(td.sourceUrl);
                        return (
                          <li key={td.id} className="flex items-start gap-2.5 px-3 py-2.5 text-xs">
                            <button
                              type="button"
                              aria-label={`完成 ${td.title}`}
                              onClick={() => void onToggleTodo(td)}
                              className="mt-0.5 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border border-[#CBD5E1] bg-white transition hover:border-[#2563EB]"
                            />
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  title={`属于子需求「${fromChild.name}」，点击查看`}
                                  onClick={() => {
                                    if (inCardMode) {
                                      if (!expandedCardIds.includes(fromChild.id)) {
                                        toggleExpandCard(fromChild.id);
                                      }
                                    } else {
                                      openMobileTopicDetail(fromChild.id);
                                    }
                                  }}
                                  className="mr-1.5 mb-1 inline-block cursor-pointer rounded border border-[#C7D2FE] bg-[#EEF2FF] px-1.5 py-0.5 align-middle text-[10px] font-medium text-[#4338CA] hover:bg-[#E0E7FF]"
                                >
                                  {fromChild.name}
                                </button>
                                <span className="whitespace-pre-line font-medium leading-snug text-[#1E293B] break-words [overflow-wrap:anywhere]">
                                  {td.title}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] text-[#64748B]">
                                {td.dueDate && td.dueDate !== '待定' ? (
                                  <span className="shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.5 tabular-nums">
                                    截止 {td.dueDate}
                                  </span>
                                ) : null}
                                {srcUrl ? (
                                  <a
                                    href={srcUrl}
                                    target={shouldOpenBlank(td.sourceUrl) ? '_blank' : '_self'}
                                    rel="noopener noreferrer"
                                    className="shrink-0 text-[#2563EB] hover:underline"
                                  >
                                    来源
                                  </a>
                                ) : null}
                                <button
                                  type="button"
                                  onClick={() => onEditTodo(td)}
                                  className="shrink-0 cursor-pointer hover:text-[#1E293B]"
                                >
                                  编辑
                                </button>
                                <button
                                  type="button"
                                  title="暂时挂起（不归档，稍后处理）"
                                  onClick={() => void onToggleHoldTodo(td)}
                                  className="shrink-0 cursor-pointer text-[#B45309] hover:underline"
                                >
                                  挂起
                                </button>
                                <button
                                  type="button"
                                  title={`从子需求「${fromChild.name}」移回主需求直属`}
                                  onClick={() => void onAssignTodoTopic(td.id, tp.id)}
                                  className="shrink-0 cursor-pointer text-[#64748B] hover:text-[#2563EB]"
                                >
                                  移回主需求
                                </button>
                              </div>
                              {td.askWho && td.askWho !== '暂无需追问' ? (
                                <div className="whitespace-pre-line text-[11px] text-[#64748B] break-words [overflow-wrap:anywhere]">
                                  需确认：{td.askWho}
                                </div>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </>
          )}

          {tpHoldEntries.length > 0 ? (
            <div className="mt-2 rounded-md border border-[#FDE68A] bg-[#FFFBEB]/60 px-3 py-2 text-xs">
              <button
                type="button"
                onClick={() => toggleHoldTodosExpand(tp.id)}
                className="flex w-full cursor-pointer items-center justify-between text-left font-medium text-[#B45309]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <PauseCircle className="h-3.5 w-3.5" />
                  另有 {tpHoldEntries.length} 项已挂起待办（暂不处理）
                </span>
                <span>{showHoldTodos ? '收起' : '查看'}</span>
              </button>
              {showHoldTodos ? (
                <ul className="mt-2 space-y-1.5 border-t border-[#FDE68A]/70 pt-2">
                  {tpHoldEntries.map(({ todo: ht, fromChild }) => (
                    <li
                      key={ht.id}
                      className="flex items-center justify-between gap-2 text-[11px] text-[#78350F]"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {fromChild ? (
                          <span className="shrink-0 rounded border border-[#FDE68A] bg-white px-1 py-0.5 text-[10px] font-medium text-[#B45309]">
                            {fromChild.name}
                          </span>
                        ) : null}
                        <span className="truncate">{ht.title}</span>
                      </div>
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
          <div className="mb-3 space-y-2">
            <textarea
              rows={2}
              value={logTextMap[tp.id] ?? ''}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                setLogTextMap((prev: Record<string, string>) => ({
                  ...prev,
                  [tp.id]: e.target.value,
                }))
              }
              onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleAddLog(tp.id);
                }
              }}
              placeholder="补记一条今日最新进展（Enter 保存，Shift+Enter 换行）..."
              className="w-full resize-y rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs leading-relaxed text-[#1E293B] outline-none placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:bg-white"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[#94A3B8]">Enter 保存 · Shift+Enter 换行</span>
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
                            className="space-y-2 rounded-md border border-[#2563EB] bg-[#F8FAFC] p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <input
                                type="date"
                                value={editLogDate}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                  setEditLogDate(e.target.value)
                                }
                                className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B]"
                              />
                              <span className="text-[11px] text-[#94A3B8]">
                                Enter 保存 · Shift+Enter 换行
                              </span>
                            </div>
                            <textarea
                              rows={4}
                              value={editLogContent}
                              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                                setEditLogContent(e.target.value)
                              }
                              onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  void handleSaveLogEdit(lg.id);
                                }
                              }}
                              placeholder="填写进展详情，支持多行分段与列表"
                              className="w-full resize-y rounded-md border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB]"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleSaveLogEdit(lg.id)}
                                className="cursor-pointer rounded bg-[#2563EB] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#1D4ED8]"
                              >
                                保存
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingLogId('')}
                                className="cursor-pointer rounded border border-[#E2E8F0] bg-white px-3 py-1 text-[11px] text-[#64748B] hover:text-[#1E293B]"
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
                          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-2">
                            <div className="min-w-0 flex-1 leading-relaxed text-[#1E293B] break-words [overflow-wrap:anywhere]">
                              <span
                                className={`mr-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${srcMeta.cls}`}
                              >
                                {srcMeta.label}
                              </span>
                              <span className="whitespace-pre-line">
                                {renderRichText(lg.content, { toLingxiUrl, shouldOpenBlank })}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#64748B] sm:shrink-0">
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
    <section
      className={`min-w-0 ${
        viewMode === 'split'
          ? 'space-y-4 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-2.5 lg:space-y-0'
          : 'space-y-4'
      }`}
    >
      {panelError ? (
        <div className="flex shrink-0 items-center justify-between rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2 text-xs text-[#DC2626]">
          <span>{panelError}</span>
          <button type="button" onClick={() => setPanelError('')} className="cursor-pointer p-0.5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Top Toolbar (collapsed on mobile when drilling into detail) */}
      <div
        className={`${
          mobileView === 'detail' ? 'hidden lg:flex' : 'flex'
        } shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3 lg:px-3.5 lg:py-2`}
      >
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
          {/* Mobile Sort Mode Toggle */}
          {mobileView !== 'detail' && (filteredTree.length >= 2 || mobileSortMode) ? (
            <button
              type="button"
              onClick={() => setMobileSortMode((v: boolean) => !v)}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium transition lg:hidden ${
                mobileSortMode
                  ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                  : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F5F9]'
              }`}
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
              {mobileSortMode ? '完成排序' : '排序'}
            </button>
          ) : null}

          {/* View Toggle (Desktop only) */}
          <div className="hidden rounded-md border border-[#E2E8F0] bg-[#F8FAFC] p-0.5 lg:inline-flex">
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
            onClick={() => {
              setShowNewTopic((v: boolean) => {
                const next = !v;
                if (next) {
                  setMobileSortMode(false);
                }
                return next;
              });
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8]"
          >
            <Plus className="h-3.5 w-3.5" />
            {showNewTopic ? '收起新建' : '新建事项'}
          </button>
        </div>
      </div>

      {/* Create New Topic Form */}
      {showNewTopic ? (
        <div
          className={`${
            mobileView === 'detail' ? 'hidden lg:block' : ''
          } shrink-0 space-y-2.5 rounded-xl border border-[#E2E8F0] bg-white p-4 text-xs lg:max-h-[42vh] lg:overflow-y-auto`}
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
            <input
              type="text"
              value={newName}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewName(e.target.value)}
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                if (e.key === 'Enter') void handleCreateTopic();
              }}
              placeholder="事项名称（如 微信开放平台迁移 / 小程序迁移）"
              className="h-8 rounded-md border border-[#E2E8F0] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-4"
            />
            <select
              value={newParentId}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                const pid = e.target.value;
                setNewParentId(pid);
                const parentTopic = formalTopicById.get(pid);
                if (parentTopic?.category) {
                  setNewCategory(parentTopic.category);
                }
              }}
              className="h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-3"
            >
              <option value="">顶级事项（独立目录）</option>
              {topLevelTopics.map((pt: TopicDto) => (
                <option key={pt.id} value={pt.id}>
                  子属于：{pt.name}
                </option>
              ))}
            </select>
            <select
              value={newCategory}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setNewCategory(e.target.value)}
              className="h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-2"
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
              className="h-8 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] sm:col-span-1"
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
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-[#475569]">当前阶段摘要（可选）</label>
              <textarea
                rows={2}
                maxLength={1000}
                value={newSummary}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setNewSummary(e.target.value)}
                placeholder="分点描述目前阶段或结论（如 资质材料已提交，等待审核生效）"
                className="w-full resize-y rounded-md border border-[#E2E8F0] px-2.5 py-1.5 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB]"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[#475569]">AI 扫描要求（选填）</label>
              <textarea
                rows={2}
                maxLength={500}
                value={newScanPrompt}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setNewScanPrompt(e.target.value)}
                placeholder="如 重点抓排期与卡点、排除打包群和无关需求"
                className="w-full resize-y rounded-md border border-[#E2E8F0] px-2.5 py-1.5 text-xs leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={!newName.trim()}
              onClick={() => {
                const pTopic = newParentId ? formalTopicById.get(newParentId) : undefined;
                setAiScanDraft({
                  topicId: null,
                  name: newName.trim(),
                  category: newCategory || '版本迭代',
                  parentId: newParentId || null,
                  parentName: pTopic?.name || '',
                  scanPrompt: newScanPrompt.trim(),
                  autoStart: true,
                });
              }}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-3 text-xs font-medium text-[#2563EB] hover:bg-[#DBEAFE] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              AI 扫描并预览
            </button>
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

      {/* Main Content */}
      {filteredTopics.length === 0 ? (
        <div className="rounded-xl border border-[#E2E8F0] bg-white px-6 py-12 text-center text-xs text-[#64748B]">
          当前筛选下暂无追踪事项，可点击右上角「新建事项」或切换至「全部」。
        </div>
      ) : (
        <>
          {/* Mobile Dedicated Drilldown Flow (Page 1: Main Topics List -> Page 2/3: Detail) */}
          <div className="min-w-0 lg:hidden">
            {mobileView === 'detail' && activeSplitTopic ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={handleMobileBack}
                    className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-xs font-medium text-[#2563EB]"
                  >
                    <ArrowLeft className="h-4 w-4 shrink-0" />
                    <span className="truncate">
                      {activeSplitTopic.parentId &&
                      formalTopicById.has(activeSplitTopic.parentId)
                        ? `返回 ${formalTopicById.get(activeSplitTopic.parentId)!.name}`
                        : '返回事项列表'}
                    </span>
                  </button>
                  {activeSplitTopic.parentId && formalTopicById.has(activeSplitTopic.parentId) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileView('list');
                        if (typeof window !== 'undefined') {
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }
                      }}
                      className="shrink-0 cursor-pointer text-[11px] text-[#64748B] hover:text-[#1E293B]"
                    >
                      全部事项
                    </button>
                  ) : null}
                </div>

                <div className="min-w-0 overflow-hidden rounded-xl border border-[#E2E8F0] bg-white p-4">
                  {renderTopicDetail(activeSplitTopic)}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {mobileSortMode ? (
                  <div className="flex items-center justify-between rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[11px] text-[#1D4ED8]">
                    <span>排序模式：点击上下箭头调整顺序，或将单条事项移入文件夹</span>
                    <button
                      type="button"
                      onClick={() => setMobileSortMode(false)}
                      className="shrink-0 cursor-pointer font-semibold underline"
                    >
                      完成
                    </button>
                  </div>
                ) : null}
                {filteredTree.map(({ parent: tp, children, allChildrenCount }, rootIdx: number) => {
                  const tpTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
                  const childTodosTotal: number = (childrenByParentId.get(tp.id) ?? []).reduce(
                    (acc: number, c: TopicDto) => acc + (activeTodosByTopic.get(c.id)?.length ?? 0),
                    0,
                  );
                  const totalTodosCount: number = tpTodos.length + childTodosTotal;
                  const meta = statusMeta(tp.status);
                  const isFolder: boolean = allChildrenCount > 0;
                  const visibleRootTopics = filteredTree.map((n) => n.parent);
                  const availableParentTargets = !isFolder
                    ? topLevelTopics.filter((p) => p.id !== tp.id)
                    : [];
                  return (
                    <div
                      key={tp.id}
                      onClick={() => {
                        if (!mobileSortMode) {
                          openMobileTopicDetail(tp.id);
                        }
                      }}
                      className={`rounded-xl border border-[#E2E8F0] bg-white p-3.5 transition ${
                        mobileSortMode ? '' : 'cursor-pointer active:bg-[#F8FAFC]'
                      } ${tp.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                          {isFolder ? (
                            <FolderOpen className="h-4 w-4 shrink-0 text-[#2563EB]" />
                          ) : null}
                          <span className="text-sm font-semibold text-[#1E293B] break-words [overflow-wrap:anywhere]">
                            {tp.name}
                          </span>
                          <span
                            className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                          {tp.pinned ? (
                            <Pin className="h-3 w-3 shrink-0 fill-[#2563EB] text-[#2563EB]" />
                          ) : null}
                        </div>
                        {mobileSortMode ? (
                          <div
                            onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
                            className="flex shrink-0 items-center gap-1"
                          >
                            <button
                              type="button"
                              disabled={rootIdx === 0}
                              aria-label="上移事项"
                              onClick={() =>
                                void handleMoveTopicByOffset(
                                  visibleRootTopics,
                                  rootIdx,
                                  -1,
                                  null,
                                )
                              }
                              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] disabled:opacity-35"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={rootIdx === visibleRootTopics.length - 1}
                              aria-label="下移事项"
                              onClick={() =>
                                void handleMoveTopicByOffset(
                                  visibleRootTopics,
                                  rootIdx,
                                  1,
                                  null,
                                )
                              }
                              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] disabled:opacity-35"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-[#94A3B8]" />
                        )}
                      </div>

                      {mobileSortMode && availableParentTargets.length > 0 ? (
                        <div
                          onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
                          className="mt-2 flex items-center gap-2 border-t border-[#F1F5F9] pt-2"
                        >
                          <select
                            aria-label="移入文件夹"
                            value=""
                            onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                              const targetPid = e.target.value;
                              if (!targetPid) return;
                              const existingChildren =
                                filteredTree.find((n) => n.parent.id === targetPid)?.children ??
                                childrenByParentId.get(targetPid) ??
                                [];
                              void onReorderTopic({
                                topicId: tp.id,
                                parentId: targetPid,
                                orderedIds: [
                                  ...existingChildren.filter((c) => c.id !== tp.id).map((c) => c.id),
                                  tp.id,
                                ],
                              });
                            }}
                            className="h-7 w-full rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-2 text-xs text-[#334155] outline-none focus:border-[#2563EB]"
                          >
                            <option value="">移入其他事项作为子需求...</option>
                            {availableParentTargets.map((pt: TopicDto) => (
                              <option key={pt.id} value={pt.id}>
                                移入：{pt.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : null}

                      {tp.summary ? (
                        <p className="mt-1.5 line-clamp-2 whitespace-pre-line text-xs leading-relaxed text-[#64748B]">
                          {tp.summary}
                        </p>
                      ) : null}

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] tabular-nums">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isFolder ? (
                            <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] font-medium text-[#4338CA]">
                              {allChildrenCount} 个子需求
                            </span>
                          ) : null}
                          {tp.leadOwner ? <span>负责人 {tp.leadOwner}</span> : null}
                          <span>剩 {totalTodosCount} 项待办</span>
                        </div>
                        <span className="shrink-0">更新 {formatShortDate(tp.lastActivityDate)}</span>
                      </div>

                      {children.length > 0 && filterTab !== 'ongoing' && filterTab !== 'all' ? (
                        <div
                          onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
                          className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[#F1F5F9] pt-2"
                        >
                          <span className="text-[11px] text-[#64748B]">命中子需求：</span>
                          {children.map((ch: TopicDto) => (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => openMobileTopicDetail(ch.id)}
                              className="cursor-pointer rounded border border-[#CBD5E1] bg-[#F8FAFC] px-2 py-0.5 text-[11px] font-medium text-[#1E293B]"
                            >
                              {ch.name}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Desktop View (Split or Cards) */}
          <div
            className={`hidden ${
              viewMode === 'split' ? 'lg:flex lg:min-h-0 lg:flex-1 lg:flex-col' : 'lg:block'
            }`}
          >
            {viewMode === 'split' ? (
              <div className="lg:flex lg:min-h-0 lg:flex-1 lg:gap-3">
                {/* Left Directory (Feishu-style compact tree + independent scroll) */}
                <div
                  ref={splitListScrollRef}
                  onDragOver={(e: React.DragEvent<HTMLDivElement>) => {
                    if (!draggingTopicId) return;
                    e.preventDefault();
                    updateDragAutoScroll(e.clientY, 'split', e.clientX);
                  }}
                  className="h-full min-h-0 w-[300px] shrink-0 space-y-0.5 overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl border border-[#E2E8F0] bg-white p-2 xl:w-[320px]"
                >
                  {filteredTree.map(({ parent: tp, children, allChildrenCount }) => {
                    const selected: boolean = activeSplitTopic?.id === tp.id;
                    const tpTodos: RadarItemDto[] = activeTodosByTopic.get(tp.id) ?? [];
                    const childTodosTotal: number = (childrenByParentId.get(tp.id) ?? []).reduce(
                      (acc: number, c: TopicDto) =>
                        acc + (activeTodosByTopic.get(c.id)?.length ?? 0),
                      0,
                    );
                    const totalTodosCount: number = tpTodos.length + childTodosTotal;
                    const meta = statusMeta(tp.status);
                    const isCollapsed: boolean = Boolean(collapsedParents[tp.id]);
                    const isFolder: boolean = allChildrenCount > 0;
                    const rowTooltip = [
                      tp.name,
                      `状态：${meta.label}`,
                      tp.leadOwner ? `负责人：${tp.leadOwner}` : '',
                      `剩 ${totalTodosCount} 项待办`,
                      tp.lastActivityDate ? `更新：${formatShortDate(tp.lastActivityDate)}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <div key={tp.id}>
                        <div
                          title={rowTooltip}
                          draggable
                          onDragStart={(e: React.DragEvent<HTMLDivElement>) =>
                            handleTopicDragStart(e, tp.id, 'split')
                          }
                          onDragOver={(e: React.DragEvent<HTMLDivElement>) =>
                            handleTopicDragOver(e, tp, 'split')
                          }
                          onDragLeave={(e: React.DragEvent<HTMLDivElement>) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              if (hoverExpandTargetRef.current === tp.id) {
                                clearHoverExpandTimer();
                              }
                              setDropIndicator((prev) =>
                                prev?.targetId === tp.id && prev.scope === 'split' ? null : prev,
                              );
                            }
                          }}
                          onDrop={(e: React.DragEvent<HTMLDivElement>) =>
                            handleTopicDrop(e, tp, 'split')
                          }
                          onDragEnd={clearDragState}
                          onClick={() => {
                            prevExternalIdRef.current = tp.id;
                            onSelectTopicId(tp.id);
                          }}
                          className={`group/split-row relative flex w-full cursor-pointer items-center justify-between gap-1 rounded-md border px-2 py-1.5 text-left transition ${
                            draggingTopicId === tp.id ? 'opacity-45' : ''
                          } ${tp.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''} ${
                            selected
                              ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]'
                              : 'border-transparent bg-transparent hover:bg-[#F1F5F9]/80'
                          }`}
                        >
                          {renderDropOverlay(tp.id, 'split')}
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <span
                              title="拖拽调整顺序或放入文件夹"
                              className="-ml-1 shrink-0 cursor-grab text-[#CBD5E1] opacity-0 transition group-hover/split-row:opacity-100 hover:text-[#64748B]"
                            >
                              <GripVertical className="h-3.5 w-3.5" />
                            </span>
                            {isFolder ? (
                              <button
                                type="button"
                                aria-label={isCollapsed ? '展开子需求' : '收起子需求'}
                                onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                  e.stopPropagation();
                                  toggleCollapseParent(tp.id);
                                }}
                                className="shrink-0 cursor-pointer rounded p-0.5 text-[#64748B] hover:bg-[#E2E8F0]/70 hover:text-[#1E293B]"
                              >
                                {isCollapsed ? (
                                  <ChevronRight className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>
                            ) : (
                              <span
                                className={`mx-1 h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                              />
                            )}
                            {isFolder ? (
                              isCollapsed ? (
                                <Folder className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                              ) : (
                                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                              )
                            ) : null}
                            <span
                              className={`min-w-0 flex-1 truncate text-xs ${
                                selected
                                  ? 'font-semibold text-[#1D4ED8]'
                                  : isFolder
                                    ? 'font-semibold text-[#1E293B]'
                                    : 'font-medium text-[#1E293B]'
                              }`}
                            >
                              {tp.name}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {isFolder ? (
                              <span className="rounded bg-[#EEF2FF] px-1 py-0.5 text-[10px] font-medium text-[#4338CA] tabular-nums">
                                {children.length === allChildrenCount
                                  ? allChildrenCount
                                  : `${children.length}/${allChildrenCount}`}
                              </span>
                            ) : null}
                            {totalTodosCount > 0 ? (
                              <span
                                title={`剩 ${totalTodosCount} 项待办`}
                                className="text-[10px] text-[#94A3B8] tabular-nums"
                              >
                                {totalTodosCount}
                              </span>
                            ) : null}
                            <button
                              type="button"
                              title={tp.pinned ? '取消置顶' : '置顶事项'}
                              onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                e.stopPropagation();
                                void onTogglePinTopic(tp);
                              }}
                              className={`shrink-0 cursor-pointer p-0.5 transition ${
                                tp.pinned
                                  ? 'text-[#2563EB]'
                                  : 'text-[#CBD5E1] opacity-0 group-hover/split-row:opacity-100 hover:text-[#2563EB]'
                              }`}
                            >
                              <Pin className={`h-3 w-3 ${tp.pinned ? 'fill-[#2563EB]' : ''}`} />
                            </button>
                            {tp.status !== 'active' ? (
                              <span
                                className={`shrink-0 rounded border px-1 py-0 text-[10px] font-medium ${meta.badgeClass}`}
                              >
                                {meta.label}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {!isCollapsed && children.length > 0 ? (
                          <div className="mt-0.5 ml-3.5 space-y-0.5 border-l border-[#E2E8F0] pl-2">
                            {children.map((child: TopicDto) => {
                              const childSelected: boolean = activeSplitTopic?.id === child.id;
                              const childMeta = statusMeta(child.status);
                              const childTodos: RadarItemDto[] =
                                activeTodosByTopic.get(child.id) ?? [];
                              const childTooltip = [
                                child.name,
                                `状态：${childMeta.label}`,
                                child.leadOwner ? `负责人：${child.leadOwner}` : '',
                                `剩 ${childTodos.length} 项待办`,
                                child.lastActivityDate
                                  ? `更新：${formatShortDate(child.lastActivityDate)}`
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' · ');
                              return (
                                <div
                                  key={child.id}
                                  title={childTooltip}
                                  draggable
                                  onDragStart={(e: React.DragEvent<HTMLDivElement>) =>
                                    handleTopicDragStart(e, child.id, 'split')
                                  }
                                  onDragOver={(e: React.DragEvent<HTMLDivElement>) =>
                                    handleTopicDragOver(e, child, 'split')
                                  }
                                  onDragLeave={(e: React.DragEvent<HTMLDivElement>) => {
                                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                      setDropIndicator((prev) =>
                                        prev?.targetId === child.id && prev.scope === 'split'
                                          ? null
                                          : prev,
                                      );
                                    }
                                  }}
                                  onDrop={(e: React.DragEvent<HTMLDivElement>) =>
                                    handleTopicDrop(e, child, 'split')
                                  }
                                  onDragEnd={clearDragState}
                                  onClick={() => {
                                    prevExternalIdRef.current = child.id;
                                    onSelectTopicId(child.id);
                                  }}
                                  className={`group/split-child relative flex w-full cursor-pointer items-center justify-between gap-1 rounded-md border px-2 py-1 text-left transition ${
                                    draggingTopicId === child.id ? 'opacity-45' : ''
                                  } ${child.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''} ${
                                    childSelected
                                      ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]'
                                      : 'border-transparent bg-transparent hover:bg-[#F1F5F9]/80'
                                  }`}
                                >
                                  {renderDropOverlay(child.id, 'split')}
                                  <div className="flex min-w-0 flex-1 items-center gap-1">
                                    <span
                                      title="拖拽调整子需求顺序或移出文件夹"
                                      className="-ml-0.5 shrink-0 cursor-grab text-[#CBD5E1] opacity-0 transition group-hover/split-child:opacity-100 hover:text-[#64748B]"
                                    >
                                      <GripVertical className="h-3 w-3" />
                                    </span>
                                    <span
                                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${childMeta.dotClass}`}
                                    />
                                    <span
                                      className={`min-w-0 flex-1 truncate text-xs ${
                                        childSelected
                                          ? 'font-semibold text-[#1D4ED8]'
                                          : 'font-normal text-[#334155]'
                                      }`}
                                    >
                                      {child.name}
                                    </span>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-1">
                                    {childTodos.length > 0 ? (
                                      <span
                                        title={`剩 ${childTodos.length} 项待办`}
                                        className="text-[10px] text-[#94A3B8] tabular-nums"
                                      >
                                        {childTodos.length}
                                      </span>
                                    ) : null}
                                    <button
                                      type="button"
                                      title={child.pinned ? '取消置顶' : '置顶事项'}
                                      onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                        e.stopPropagation();
                                        void onTogglePinTopic(child);
                                      }}
                                      className={`shrink-0 cursor-pointer p-0.5 transition ${
                                        child.pinned
                                          ? 'text-[#2563EB]'
                                          : 'text-[#CBD5E1] opacity-0 group-hover/split-child:opacity-100 hover:text-[#2563EB]'
                                      }`}
                                    >
                                      <Pin
                                        className={`h-2.5 w-2.5 ${child.pinned ? 'fill-[#2563EB]' : ''}`}
                                      />
                                    </button>
                                    {child.status !== 'active' ? (
                                      <span
                                        className={`shrink-0 rounded border px-1 py-0 text-[10px] font-medium ${childMeta.badgeClass}`}
                                      >
                                        {childMeta.label}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                {/* Right Detail */}
                <div
                  ref={splitDetailScrollRef}
                  className="h-full min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl border border-[#E2E8F0] bg-white p-4 sm:p-5"
                >
                  {activeSplitTopic ? renderTopicDetail(activeSplitTopic) : null}
                </div>
              </div>
            ) : (
              /* Collapsible Card Flow View */
              <div className="min-w-0 space-y-3">
                {filteredTree.map(({ parent: tp, children, allChildrenCount }) => {
                  const isFolder: boolean = allChildrenCount > 0;

                  const renderCardItem = (cardTp: TopicDto, isChildCard = false) => {
                    const cardExpanded: boolean = expandedCardIds.includes(cardTp.id);
                    const cardDirectTodos: RadarItemDto[] = activeTodosByTopic.get(cardTp.id) ?? [];
                    const cardInheritedTodos: Array<{ todo: RadarItemDto; fromChild: TopicDto }> =
                      !isChildCard
                        ? (childrenByParentId.get(cardTp.id) ?? []).flatMap((ch: TopicDto) =>
                            (activeTodosByTopic.get(ch.id) ?? []).map((todo: RadarItemDto) => ({
                              todo,
                              fromChild: ch,
                            })),
                          )
                        : [];
                    const cardTodoEntries: Array<{ todo: RadarItemDto; fromChild: TopicDto | null }> =
                      [
                        ...cardDirectTodos.map((todo: RadarItemDto) => ({
                          todo,
                          fromChild: null as TopicDto | null,
                        })),
                        ...cardInheritedTodos,
                      ];
                    const cardMeta = statusMeta(cardTp.status);
                    const cardParent = cardTp.parentId
                      ? formalTopicById.get(cardTp.parentId)
                      : undefined;
                    const otherCardTopics = formalTopics.filter((x: TopicDto) => x.id !== cardTp.id);
                    const isEditingCard = editingTopicId === cardTp.id;
                    const isMergingCard = mergingTopicId === cardTp.id;
                    const isDeletingCard = deletingTopicId === cardTp.id;
                    const canDragCard =
                      !isChildCard && !isEditingCard && !isMergingCard && !isDeletingCard;

                    return (
                      <div
                        key={cardTp.id}
                        draggable={canDragCard}
                        onDragStart={
                          canDragCard
                            ? (e: React.DragEvent<HTMLDivElement>) =>
                                handleTopicDragStart(e, cardTp.id, 'card')
                            : undefined
                        }
                        onDragOver={
                          canDragCard
                            ? (e: React.DragEvent<HTMLDivElement>) =>
                                handleTopicDragOver(e, cardTp, 'card')
                            : undefined
                        }
                        onDragLeave={
                          canDragCard
                            ? (e: React.DragEvent<HTMLDivElement>) => {
                                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                  setDropIndicator((prev) =>
                                    prev?.targetId === cardTp.id && prev.scope === 'card'
                                      ? null
                                      : prev,
                                  );
                                }
                              }
                            : undefined
                        }
                        onDrop={
                          canDragCard
                            ? (e: React.DragEvent<HTMLDivElement>) =>
                                handleTopicDrop(e, cardTp, 'card')
                            : undefined
                        }
                        onDragEnd={canDragCard ? clearDragState : undefined}
                        className={`group/card relative min-w-0 rounded-xl border border-[#E2E8F0] bg-white p-4 transition hover:border-[#CBD5E1] ${
                          draggingTopicId === cardTp.id ? 'opacity-45' : ''
                        } ${cardTp.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''} ${
                          isChildCard ? 'bg-[#F8FAFC]/50' : ''
                        }`}
                      >
                        {canDragCard ? renderDropOverlay(cardTp.id, 'card') : null}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => toggleExpandCard(cardTp.id)}
                            onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleExpandCard(cardTp.id);
                              }
                            }}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                          >
                            {canDragCard ? (
                              <span
                                title="拖拽排序或拖入其他卡片作为子需求"
                                className="-ml-1 shrink-0 cursor-grab text-[#CBD5E1] transition group-hover/card:text-[#64748B]"
                              >
                                <GripVertical className="h-4 w-4" />
                              </span>
                            ) : null}
                            <span className="shrink-0 text-[#64748B]">
                              {cardExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </span>
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                              {isChildCard ? (
                                <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
                              ) : isFolder ? (
                                <FolderOpen className="h-4 w-4 shrink-0 text-[#2563EB]" />
                              ) : null}
                              <span className="text-sm font-semibold text-[#1E293B] break-words [overflow-wrap:anywhere]">
                                {cardTp.name}
                              </span>
                              <span
                                className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${cardMeta.badgeClass}`}
                              >
                                {cardMeta.label}
                              </span>
                              {cardExpanded ? (
                                <span className="shrink-0 whitespace-nowrap rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] text-[#64748B]">
                                  {cardTp.category}
                                </span>
                              ) : null}
                              {!isChildCard && isFolder && !cardExpanded ? (
                                <span className="shrink-0 whitespace-nowrap rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[11px] font-medium text-[#4338CA] tabular-nums">
                                  {children.length} 个子需求
                                </span>
                              ) : null}
                              {!cardExpanded ? (
                                <>
                                  <span className="shrink-0 whitespace-nowrap rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] text-[#64748B]">
                                    剩 {cardTodoEntries.length} 项待办
                                  </span>
                                  <span className="shrink-0 whitespace-nowrap text-[11px] text-[#64748B] tabular-nums">
                                    更新 {formatShortDate(cardTp.lastActivityDate)}
                                  </span>
                                </>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex max-w-full flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              title={cardTp.pinned ? '取消置顶' : '置顶事项'}
                              onClick={() => void onTogglePinTopic(cardTp)}
                              className={`inline-flex h-7 cursor-pointer items-center justify-center rounded-md border px-2 transition ${
                                cardTp.pinned
                                  ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
                                  : 'border-[#E2E8F0] bg-white text-[#94A3B8] hover:text-[#2563EB]'
                              }`}
                            >
                              <Pin
                                className={`h-3.5 w-3.5 ${cardTp.pinned ? 'fill-[#2563EB]' : ''}`}
                              />
                            </button>
                            <select
                              aria-label="修改事项状态"
                              value={cardTp.status}
                              onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                                void handleChangeTopicStatus(cardTp, e.target.value as TopicStatus)
                              }
                              className="h-7 cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#1E293B]"
                            >
                              <option value="active">推进中</option>
                              <option value="blocked">有卡点</option>
                              <option value="on_hold">已挂起</option>
                              <option value="done">已完结</option>
                            </select>
                            {cardExpanded ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setAiScanDraft({
                                      topicId: cardTp.id,
                                      name: cardTp.name,
                                      category: cardTp.category || '版本迭代',
                                      parentId: cardTp.parentId,
                                      parentName: cardParent?.name || '',
                                      scanPrompt: '',
                                      autoStart: false,
                                    })
                                  }
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-2 text-xs font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                                >
                                  <Sparkles className="h-3 w-3" />
                                  AI 扫描关联
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStartEditTopic(cardTp)}
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#475569] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
                                >
                                  <Pencil className="h-3 w-3" />
                                  编辑
                                </button>
                                {otherCardTopics.length > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMergingTopicId(isMergingCard ? '' : cardTp.id);
                                      setMergeTargetId(otherCardTopics[0].id);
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
                                    setDeletingTopicId(isDeletingCard ? '' : cardTp.id);
                                    setMergingTopicId('');
                                  }}
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 text-xs text-[#64748B] hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => toggleExpandCard(cardTp.id)}
                              className="h-7 cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-2.5 text-xs text-[#475569] hover:bg-[#F1F5F9]"
                            >
                              {cardExpanded ? '收起' : '展开详情'}
                            </button>
                          </div>
                        </div>

                        {!isEditingCard ? (
                          <>
                            {cardTp.summary ? (
                              <p
                                onClick={() => toggleExpandCard(cardTp.id)}
                                className={`mt-2 cursor-pointer pl-6 whitespace-pre-line text-xs leading-relaxed text-[#475569] break-words [overflow-wrap:anywhere] ${
                                  cardExpanded ? '' : 'line-clamp-3'
                                }`}
                              >
                                {renderRichText(cardTp.summary, { toLingxiUrl, shouldOpenBlank })}
                              </p>
                            ) : null}
                            {cardTp.leadOwner ||
                            cardTp.contacts.length > 0 ||
                            cardTp.owners ||
                            cardExpanded ? (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-6 text-[11px] text-[#64748B]">
                                {cardTp.leadOwner ? (
                                  <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-medium text-[#1E293B]">
                                    负责人：{cardTp.leadOwner}
                                  </span>
                                ) : null}
                                {cardTp.contacts.length > 0 ? (
                                  cardTp.contacts.map((c: TopicContact, idx: number) => (
                                    <span
                                      key={`${c.role}-${c.name}-${idx}`}
                                      className={`rounded border px-1.5 py-0.5 font-medium ${contactRoleBadgeClass(c.role)}`}
                                    >
                                      {c.role} · {c.name}
                                    </span>
                                  ))
                                ) : !cardTp.leadOwner && cardTp.owners ? (
                                  <span>相关人：{cardTp.owners}</span>
                                ) : null}
                                {cardExpanded ? (
                                  <span>最近更新：{cardTp.lastActivityDate || '暂无'}</span>
                                ) : null}
                              </div>
                            ) : null}
                          </>
                        ) : null}

                        {/* Collapsed Summary Preview */}
                        {!cardExpanded ? (
                          <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-[#F1F5F9] pt-2.5 text-xs md:grid-cols-2">
                            <div className="min-w-0 space-y-1">
                              <div className="text-[11px] font-medium text-[#64748B]">最近进度</div>
                              {cardTp.logs.length > 0 ? (
                                cardTp.logs.slice(0, 2).map((lg: TopicLogDto) => (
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
                            <div className="min-w-0 space-y-1">
                              <div className="text-[11px] font-medium text-[#64748B]">剩余待办</div>
                              {cardDirectTodos.length > 0 ? (
                                cardDirectTodos.slice(0, 3).map((td: RadarItemDto) => (
                                  <div
                                    key={td.id}
                                    className="flex items-center gap-1.5 truncate text-[#334155]"
                                  >
                                    <button
                                      type="button"
                                      aria-label={`完成 ${td.title}`}
                                      onClick={() => void onToggleTodo(td)}
                                      className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border border-[#CBD5E1] hover:border-[#2563EB]"
                                    />
                                    <span className="truncate">{td.title}</span>
                                  </div>
                                ))
                              ) : cardInheritedTodos.length > 0 ? (
                                <div className="text-[11px] text-[#4338CA]">
                                  共 {cardInheritedTodos.length} 项分布于子需求（展开查看）
                                </div>
                              ) : (
                                <div className="text-[11px] text-[#94A3B8]">当前已清零</div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="mt-3 border-t border-[#E2E8F0] pt-4">
                            {renderTopicDetail(cardTp, true, true)}
                          </div>
                        )}
                      </div>
                    );
                  };

                  return (
                    <div key={tp.id} className="space-y-2">
                      {renderCardItem(tp, false)}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
      {aiScanDraft ? (
        <TopicAiScanModal
          draft={aiScanDraft}
          categories={categories}
          topLevelTopics={topLevelTopics}
          existingTopic={
            aiScanDraft.topicId ? formalTopicById.get(aiScanDraft.topicId) ?? null : null
          }
          onClose={() => setAiScanDraft(null)}
          onApplied={async (appliedId: string) => {
            setNewName('');
            setNewParentId('');
            setNewSummary('');
            setNewScanPrompt('');
            setNewLeadOwner('');
            setNewContacts([]);
            newContactPendingRef.current = null;
            setShowNewTopic(false);
            setAddingChildForId('');
            setChildName('');
            setChildLeadOwner('');
            setChildSummary('');
            await onBoardRefresh();
            onSelectTopicId(appliedId);
          }}
          toLingxiUrl={toLingxiUrl}
          shouldOpenBlank={shouldOpenBlank}
        />
      ) : null}
    </section>
  );
}
