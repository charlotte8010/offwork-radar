import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import { toast } from 'sonner';
import {
  Archive,
  Check,
  ChevronDown,
  Image as ImageIcon,
  PauseCircle,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  BoardResponse,
  CategoriesResponse,
  CoreGroupInfo,
  CreateRadarItemRequest,
  DeleteCategoryResponse,
  RadarImageRef,
  RadarItemDto,
  RadarPriority,
  ReorderTopicRequest,
  SyncStatusDto,
  TopicContact,
  TopicDto,
  TopicStatus,
  UpdateRadarItemRequest,
} from '@shared/api.interface';
import { radarApi } from '@/api';
import AiWorkbenchDrawer from './AiWorkbenchDrawer';
import EditRadarItemModal, { type CreateTodoDefaults } from './EditRadarItemModal';
import ImageLightboxModal from './ImageLightboxModal';
import LlmSettingsModal from './LlmSettingsModal';
import SearchResultsPanel from './SearchResultsPanel';
import TopicProgressPanel from './TopicProgressPanel';
import TopicSuggestModal from './TopicSuggestModal';
import UndoBanner, { type UndoBannerState } from './UndoBanner';
import { renderRichText } from './textUtils';

const ARCHIVE_TAB = '__ARCHIVED__';
const ON_HOLD_TAB = '__ON_HOLD__';

function isUrgentDue(dueDate: string): boolean {
  if (!dueDate || dueDate === '待定') return false;
  if (dueDate === '本版本内') return true;
  const target: Date = new Date(dueDate);
  if (Number.isNaN(target.getTime())) return false;
  const today: Date = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays: number = (target.getTime() - today.getTime()) / 86400000;
  return diffDays <= 2;
}

function priorityDotClass(priority: RadarPriority): string {
  if (priority === 'high') return 'bg-[#DC2626]';
  if (priority === 'low') return 'bg-[#94A3B8]';
  return 'bg-[#D97706]';
}

function isInLarkClient(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Lark|Feishu/i.test(navigator.userAgent);
}

function toLingxiUrl(url: string): string {
  return url || '';
}

function shouldOpenBlank(rawUrl: string): boolean {
  return !rawUrl.startsWith('https://applink.feishu.cn/') || !isInLarkClient();
}

type ExitAnimStage = 'checked' | 'collapsing';

export default function RadarPage() {
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [showGroups, setShowGroups] = useState<boolean>(false);

  // Standup state
  const [standupInput, setStandupInput] = useState<string>('');
  const [submittingStandup, setSubmittingStandup] = useState<boolean>(false);

  // Main tab & Topic Progress state
  const [activeMainTab, setActiveMainTab] = useState<'board' | 'topics'>('board');
  const [topicViewMode, setTopicViewMode] = useState<'split' | 'cards'>(() => {
    if (typeof window === 'undefined') return 'split';
    return window.localStorage.getItem('offwork_radar_topic_view') === 'cards' ? 'cards' : 'split';
  });
  const [selectedTopicId, setSelectedTopicId] = useState<string>('');
  const [showSuggestModal, setShowSuggestModal] = useState<boolean>(false);
  const [dismissSuggestBanner, setDismissSuggestBanner] = useState<boolean>(false);

  // Category & Todo filter state
  const [activeCategory, setActiveCategory] = useState<string>('全部');
  const lastCategoryRef = useRef<string>('全部');
  const [pinnedEmptyCat, setPinnedEmptyCat] = useState<string>('');
  const [activeSubTag, setActiveSubTag] = useState<string>('全部');
  const [onlyUrgent, setOnlyUrgent] = useState<boolean>(false);
  const [onlyPromise, setOnlyPromise] = useState<boolean>(false);

  // Category CRUD UI state
  const [managingCats, setManagingCats] = useState<boolean>(false);
  const [addingCatTab, setAddingCatTab] = useState<boolean>(false);
  const [newCatTabName, setNewCatTabName] = useState<string>('');
  const [editingCat, setEditingCat] = useState<string | null>(null);
  const [editingCatValue, setEditingCatValue] = useState<string>('');

  // Per-item category dropdown state
  const [openMenuItemId, setOpenMenuItemId] = useState<string | null>(null);
  const [menuCreatingCat, setMenuCreatingCat] = useState<boolean>(false);
  const [menuNewCatName, setMenuNewCatName] = useState<string>('');
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Two-stage completion / exit collapse & in-place enter expansion animation state
  const [exitingStages, setExitingStages] = useState<Record<string, ExitAnimStage>>({});
  const [enteringIds, setEnteringIds] = useState<string[]>([]);
  const [restoredHighlightIds, setRestoredHighlightIds] = useState<string[]>([]);
  const exitTimersRef = useRef<Map<string, number[]>>(new Map());
  const enterCancelsRef = useRef<Map<string, () => void>>(new Map());
  const pinnedOrderRef = useRef<Map<string, number>>(new Map());
  const [expandedContextIds, setExpandedContextIds] = useState<string[]>([]);

  // Undo banner state
  const [undoBanner, setUndoBanner] = useState<UndoBannerState | null>(null);

  // Image lightbox state
  const [lightboxState, setLightboxState] = useState<{
    images: RadarImageRef[];
    index: number;
  } | null>(null);

  // Edit plan modal state
  const [editingItem, setEditingItem] = useState<RadarItemDto | null>(null);
  const [showLlmModal, setShowLlmModal] = useState<boolean>(false);
  const [showAiWorkbench, setShowAiWorkbench] = useState<boolean>(false);

  // Global search state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Remote Feishu sync state
  const [syncStatus, setSyncStatus] = useState<SyncStatusDto | null>(null);
  const [triggeringSync, setTriggeringSync] = useState<boolean>(false);
  const [syncNotice, setSyncNotice] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);
  const prevSyncStateRef = useRef<{ requestId: string; status: string }>({
    requestId: '',
    status: 'idle',
  });

  // New Todo modal state
  const [createTodoDefaults, setCreateTodoDefaults] = useState<CreateTodoDefaults | null>(null);
  const [updatingStatusTopicIds, setUpdatingStatusTopicIds] = useState<Record<string, boolean>>({});

  const showBanner = useCallback((message: string, onUndo: () => Promise<void> | void) => {
    setUndoBanner({ id: Date.now(), message, onUndo });
  }, []);

  const dismissBanner = useCallback(() => {
    setUndoBanner(null);
  }, []);

  const toggleContext = useCallback((id: string) => {
    setExpandedContextIds((prev: string[]) =>
      prev.includes(id) ? prev.filter((x: string) => x !== id) : [...prev, id],
    );
  }, []);

  const openImageLightbox = useCallback((images: RadarImageRef[], index: number) => {
    if (images.length === 0) return;
    setLightboxState({ images, index });
  }, []);

  const clearEnterAnim = useCallback((id: string) => {
    const cancel = enterCancelsRef.current.get(id);
    if (cancel) {
      cancel();
      enterCancelsRef.current.delete(id);
    }
    setEnteringIds((prev: string[]) =>
      prev.includes(id) ? prev.filter((x: string) => x !== id) : prev,
    );
    setRestoredHighlightIds((prev: string[]) =>
      prev.includes(id) ? prev.filter((x: string) => x !== id) : prev,
    );
  }, []);

  const triggerEnterAnim = useCallback(
    (id: string) => {
      clearEnterAnim(id);
      setEnteringIds((prev: string[]) => (prev.includes(id) ? prev : [...prev, id]));
      setRestoredHighlightIds((prev: string[]) => (prev.includes(id) ? prev : [...prev, id]));
      let cancelled = false;
      let raf1 = 0;
      let raf2 = 0;
      let highlightTimer = 0;
      raf1 = window.requestAnimationFrame(() => {
        if (cancelled) return;
        raf2 = window.requestAnimationFrame(() => {
          if (cancelled) return;
          setEnteringIds((prev: string[]) => prev.filter((x: string) => x !== id));
        });
      });
      highlightTimer = window.setTimeout(() => {
        if (cancelled) return;
        setRestoredHighlightIds((prev: string[]) => prev.filter((x: string) => x !== id));
        enterCancelsRef.current.delete(id);
      }, 550);
      enterCancelsRef.current.set(id, () => {
        cancelled = true;
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
        window.clearTimeout(highlightTimer);
      });
    },
    [clearEnterAnim],
  );

  const clearExitAnim = useCallback((id: string) => {
    const timers = exitTimersRef.current.get(id);
    if (timers) {
      for (const tid of timers) {
        window.clearTimeout(tid);
      }
      exitTimersRef.current.delete(id);
    }
    setExitingStages((prev: Record<string, ExitAnimStage>) => {
      if (!(id in prev)) return prev;
      const next: Record<string, ExitAnimStage> = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const scheduleExitCollapse = useCallback(
    (id: string, twoStage: boolean, onDone: () => void) => {
      clearEnterAnim(id);
      clearExitAnim(id);
      setOpenMenuItemId((prev: string | null) => (prev === id ? null : prev));
      if (twoStage) {
        setExitingStages((prev: Record<string, ExitAnimStage>) => ({
          ...prev,
          [id]: 'checked',
        }));
        const t1: number = window.setTimeout(() => {
          setExitingStages((prev: Record<string, ExitAnimStage>) => ({
            ...prev,
            [id]: 'collapsing',
          }));
        }, 90);
        const t2: number = window.setTimeout(() => {
          clearExitAnim(id);
          onDone();
        }, 390);
        exitTimersRef.current.set(id, [t1, t2]);
      } else {
        setExitingStages((prev: Record<string, ExitAnimStage>) => ({
          ...prev,
          [id]: 'collapsing',
        }));
        const t: number = window.setTimeout(() => {
          clearExitAnim(id);
          onDone();
        }, 270);
        exitTimersRef.current.set(id, [t]);
      }
    },
    [clearEnterAnim, clearExitAnim],
  );

  useEffect(() => {
    const timersMap = exitTimersRef.current;
    const cancelsMap = enterCancelsRef.current;
    return () => {
      for (const list of timersMap.values()) {
        for (const tid of list) {
          window.clearTimeout(tid);
        }
      }
      timersMap.clear();
      for (const cancel of cancelsMap.values()) {
        cancel();
      }
      cancelsMap.clear();
    };
  }, []);

  const loadBoard = useCallback(async (isRefresh: boolean) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setErrorMsg('');
    try {
      const data: BoardResponse = await radarApi.fetchBoard();
      const nextPinnedOrder = new Map<string, number>();
      let orderIdx = 0;
      for (const it of [...data.standup, ...data.todos]) {
        if (it.pinned) {
          nextPinnedOrder.set(it.id, orderIdx);
          orderIdx += 1;
        }
      }
      pinnedOrderRef.current = nextPinnedOrder;
      setBoard(data);
    } catch (error) {
      logger.error('加载看板失败', error);
      setErrorMsg('数据加载失败，请点击右上角刷新重试');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const refreshTopicsSilently = useCallback(async () => {
    try {
      const data: BoardResponse = await radarApi.fetchBoard();
      setBoard((prev: BoardResponse | null) =>
        prev ? { ...prev, topics: data.topics } : data,
      );
    } catch (error) {
      logger.warn('静默刷新事项进度失败', error);
    }
  }, []);

  const refreshBoardSilently = useCallback(async () => {
    try {
      const data: BoardResponse = await radarApi.fetchBoard();
      let nextMaxIdx =
        pinnedOrderRef.current.size > 0
          ? Math.max(...Array.from(pinnedOrderRef.current.values())) + 1
          : 0;
      for (const it of [...data.standup, ...data.todos]) {
        if (it.pinned && !pinnedOrderRef.current.has(it.id)) {
          pinnedOrderRef.current.set(it.id, nextMaxIdx);
          nextMaxIdx += 1;
        }
      }
      setBoard(data);
    } catch (error) {
      logger.warn('静默刷新看板数据失败', error);
    }
  }, []);

  useEffect(() => {
    void loadBoard(false);
    radarApi
      .fetchSyncStatus()
      .then((st: SyncStatusDto) => {
        setSyncStatus(st);
        prevSyncStateRef.current = { requestId: st.requestId, status: st.status };
      })
      .catch((error: unknown) => {
        logger.warn('获取初始同步状态失败', error);
      });
  }, [loadBoard]);

  const isRemoteSyncActive: boolean =
    syncStatus?.status === 'pending' || syncStatus?.status === 'running';

  useEffect(() => {
    if (!isRemoteSyncActive) return undefined;

    const timer: number = window.setInterval(() => {
      void radarApi
        .fetchSyncStatus()
        .then((st: SyncStatusDto) => {
          const prev = prevSyncStateRef.current;

          if (st.status === 'pending' && st.requestedAt) {
            const reqMs: number = new Date(st.requestedAt).getTime();
            if (!Number.isNaN(reqMs) && Date.now() - reqMs > 25000) {
              setSyncStatus({ ...st, status: 'idle' });
              prevSyncStateRef.current = { requestId: st.requestId, status: 'idle' };
              setSyncNotice({
                type: 'error',
                text: '电脑端暂未响应同步（可能已关机或断网），可稍后重试或直接在电脑运行下班归档',
              });
              return;
            }
            setSyncNotice({
              type: 'info',
              text: st.message || '已向电脑发送同步请求，等待响应...',
            });
          } else if (st.status === 'running') {
            if (st.startedAt) {
              const startMs: number = new Date(st.startedAt).getTime();
              if (!Number.isNaN(startMs) && Date.now() - startMs > 4 * 60 * 1000) {
                setSyncStatus({ ...st, status: 'idle' });
                prevSyncStateRef.current = { requestId: st.requestId, status: 'idle' };
                setSyncNotice({
                  type: 'error',
                  text: '飞书同步等待超时，请重试或检查电脑运行状态',
                });
                return;
              }
            }
            setSyncNotice({
              type: 'info',
              text: st.message || '电脑正在后台扫描飞书记录与图片...',
            });
          } else if (
            st.status === 'done' &&
            (prev.status === 'pending' || prev.status === 'running' || prev.requestId !== st.requestId)
          ) {
            setSyncNotice({
              type: 'success',
              text: st.message || '飞书记录同步完成，已更新至最新状态',
            });
            void loadBoard(true);
          } else if (st.status === 'error') {
            setSyncNotice({
              type: 'error',
              text: st.message || '电脑端同步飞书记录失败，请检查日志',
            });
          }

          setSyncStatus(st);
          prevSyncStateRef.current = { requestId: st.requestId, status: st.status };
        })
        .catch((error: unknown) => {
          logger.warn('轮询飞书同步状态失败', error);
        });
    }, 2500);

    return () => {
      window.clearInterval(timer);
    };
  }, [isRemoteSyncActive, loadBoard]);

  const handleTriggerFeishuSync = async () => {
    if (triggeringSync || isRemoteSyncActive) return;
    setTriggeringSync(true);
    setErrorMsg('');
    try {
      const next: SyncStatusDto = await radarApi.triggerFeishuSync();
      setSyncStatus(next);
      prevSyncStateRef.current = { requestId: next.requestId, status: next.status };
      setSyncNotice({
        type: 'info',
        text: next.message || '已向电脑发送同步请求，等待响应...',
      });
    } catch (error) {
      logger.error('发起飞书同步失败', error);
      setSyncNotice({
        type: 'error',
        text: '发起飞书同步失败，请稍后重试',
      });
    } finally {
      setTriggeringSync(false);
    }
  };

  // Close per-item category menu on outside click
  useEffect(() => {
    if (!openMenuItemId) return undefined;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (menuContainerRef.current && menuContainerRef.current.contains(target)) {
        return;
      }
      setOpenMenuItemId(null);
      setMenuCreatingCat(false);
      setMenuNewCatName('');
    };
    document.addEventListener('mousedown', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [openMenuItemId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const standupItems: RadarItemDto[] = useMemo(() => board?.standup ?? [], [board]);
  const todoItems: RadarItemDto[] = useMemo(() => board?.todos ?? [], [board]);
  const categories: string[] = useMemo(() => board?.categories ?? [], [board]);
  const topics: TopicDto[] = useMemo(() => board?.topics ?? [], [board]);

  const formalTopics: TopicDto[] = useMemo(
    () => topics.filter((t: TopicDto) => t.status !== 'suggested'),
    [topics],
  );
  const suggestedTopics: TopicDto[] = useMemo(
    () => topics.filter((t: TopicDto) => t.status === 'suggested'),
    [topics],
  );
  const ongoingTopicsCount: number = useMemo(
    () => formalTopics.filter((t: TopicDto) => t.status === 'active' || t.status === 'blocked').length,
    [formalTopics],
  );
  const topicNameById: Map<string, string> = useMemo(() => {
    const formalById = new Map<string, TopicDto>();
    for (const t of topics) {
      if (t.status !== 'suggested') {
        formalById.set(t.id, t);
      }
    }
    const map = new Map<string, string>();
    for (const t of formalById.values()) {
      const parent = t.parentId ? formalById.get(t.parentId) : undefined;
      map.set(t.id, parent ? `${parent.name} / ${t.name}` : t.name);
    }
    return map;
  }, [topics]);

  const compareRadarItems = useCallback((a: RadarItemDto, b: RadarItemDto): number => {
    const ap: boolean = Boolean(a.pinned);
    const bp: boolean = Boolean(b.pinned);
    if (ap !== bp) return ap ? -1 : 1;
    if (ap && bp) {
      const oa: number = pinnedOrderRef.current.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const ob: number = pinnedOrderRef.current.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (oa !== ob) return oa - ob;
    }
    if (a.createdAt !== b.createdAt) {
      return b.createdAt.localeCompare(a.createdAt);
    }
    return a.id.localeCompare(b.id);
  }, []);

  const activeStandup: RadarItemDto[] = useMemo(
    () =>
      standupItems
        .filter((item: RadarItemDto) => !item.done && !item.onHold)
        .sort(compareRadarItems),
    [standupItems, compareRadarItems],
  );

  const activeTodos: RadarItemDto[] = useMemo(
    () =>
      todoItems
        .filter((item: RadarItemDto) => !item.done && !item.onHold)
        .sort(compareRadarItems),
    [todoItems, compareRadarItems],
  );

  const onHoldItems: RadarItemDto[] = useMemo(
    () =>
      [
        ...standupItems.filter((item: RadarItemDto) => !item.done && item.onHold),
        ...todoItems.filter((item: RadarItemDto) => !item.done && item.onHold),
      ].sort(compareRadarItems),
    [standupItems, todoItems, compareRadarItems],
  );

  const archivedItems: RadarItemDto[] = useMemo(
    () =>
      [
        ...standupItems.filter((item: RadarItemDto) => item.done),
        ...todoItems.filter((item: RadarItemDto) => item.done),
      ].sort(compareRadarItems),
    [standupItems, todoItems, compareRadarItems],
  );

  const categoryCounts: Array<{ name: string; count: number }> = useMemo(() => {
    const map = new Map<string, number>();
    map.set('全部', activeTodos.length);
    for (const c of categories) {
      map.set(c, 0);
    }
    for (const t of activeTodos) {
      const cat: string = t.category || '日常协作';
      map.set(cat, (map.get(cat) ?? 0) + 1);
    }
    return Array.from(map.entries()).map(([name, count]: [string, number]) => ({ name, count }));
  }, [activeTodos, categories]);

  const isArchiveView: boolean = activeCategory === ARCHIVE_TAB;
  const isOnHoldView: boolean = activeCategory === ON_HOLD_TAB;

  const visibleCategoryCounts: Array<{ name: string; count: number }> = useMemo(() => {
    return categoryCounts.filter(
      ({ name, count }: { name: string; count: number }) =>
        name === '全部' ||
        count > 0 ||
        managingCats ||
        editingCat === name ||
        pinnedEmptyCat === name,
    );
  }, [categoryCounts, managingCats, editingCat, pinnedEmptyCat]);

  useEffect(() => {
    if (isArchiveView || isOnHoldView || activeCategory === '全部') return;
    const stillVisible: boolean = visibleCategoryCounts.some(
      (c: { name: string; count: number }) => c.name === activeCategory,
    );
    if (!stillVisible) {
      setActiveCategory('全部');
      setActiveSubTag('全部');
    }
  }, [isArchiveView, isOnHoldView, activeCategory, visibleCategoryCounts]);

  const currentListBase: RadarItemDto[] = useMemo(() => {
    if (isArchiveView) return archivedItems;
    if (isOnHoldView) return onHoldItems;
    if (activeCategory === '全部') return activeTodos;
    return activeTodos.filter((t: RadarItemDto) => (t.category || '日常协作') === activeCategory);
  }, [isArchiveView, isOnHoldView, archivedItems, onHoldItems, activeTodos, activeCategory]);

  const subTags: string[] = useMemo(() => {
    const set = new Set<string>(['全部']);
    for (const t of currentListBase) {
      if (t.subTag) set.add(t.subTag);
    }
    return Array.from(set);
  }, [currentListBase]);

  const filteredItems: RadarItemDto[] = useMemo(() => {
    return currentListBase
      .filter((t: RadarItemDto) => {
        if (activeSubTag !== '全部' && t.subTag !== activeSubTag) return false;
        if (!isArchiveView && !isOnHoldView && onlyUrgent && !isUrgentDue(t.dueDate) && t.priority !== 'high') {
          return false;
        }
        if (!isArchiveView && !isOnHoldView && onlyPromise && !t.isSelfPromise) return false;
        return true;
      })
      .sort(compareRadarItems);
  }, [currentListBase, activeSubTag, isArchiveView, isOnHoldView, onlyUrgent, onlyPromise, compareRadarItems]);

  const applyLocalDone = useCallback(
    (
      item: RadarItemDto,
      nextDone: boolean,
      restoreFlags?: { onHold?: boolean; pinned?: boolean },
    ) => {
      setBoard((prev: BoardResponse | null) => {
        if (!prev) return prev;
        const patchList = (list: RadarItemDto[]): RadarItemDto[] =>
          list.map((x: RadarItemDto) =>
            x.id === item.id
              ? {
                  ...x,
                  done: nextDone,
                  onHold: nextDone ? false : (restoreFlags?.onHold ?? x.onHold),
                  pinned: nextDone ? false : (restoreFlags?.pinned ?? x.pinned),
                }
              : x,
          );
        return {
          ...prev,
          standup: item.section === 'standup' ? patchList(prev.standup) : prev.standup,
          todos: item.section === 'todo' ? patchList(prev.todos) : prev.todos,
        };
      });
    },
    [],
  );

  const applyLocalHold = useCallback((item: RadarItemDto, nextHold: boolean) => {
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      const patchList = (list: RadarItemDto[]): RadarItemDto[] =>
        list.map((x: RadarItemDto) =>
          x.id === item.id ? { ...x, onHold: nextHold, done: nextHold ? false : x.done } : x,
        );
      return {
        ...prev,
        standup: item.section === 'standup' ? patchList(prev.standup) : prev.standup,
        todos: item.section === 'todo' ? patchList(prev.todos) : prev.todos,
      };
    });
  }, []);

  const handleToggleHold = async (item: RadarItemDto) => {
    if (exitingStages[item.id]) return;
    const nextHold: boolean = !item.onHold;
    const useCollapseAnim: boolean =
      activeMainTab === 'board' && searchQuery.trim().length === 0;

    if (useCollapseAnim) {
      scheduleExitCollapse(item.id, false, () => {
        applyLocalHold(item, nextHold);
      });
    } else {
      applyLocalHold(item, nextHold);
    }

    try {
      await radarApi.updateRadarItem(item.id, { onHold: nextHold });
      showBanner(nextHold ? `已挂起「${item.title}」` : `已恢复「${item.title}」`, async () => {
        clearExitAnim(item.id);
        applyLocalHold(item, !nextHold);
        if (useCollapseAnim) {
          triggerEnterAnim(item.id);
        }
        await radarApi.updateRadarItem(item.id, { onHold: !nextHold });
      });
    } catch (error) {
      logger.error('同步挂起状态失败', error);
      clearExitAnim(item.id);
      applyLocalHold(item, !nextHold);
      setErrorMsg('同步挂起状态失败，请重试');
      toast.error('网络或云端服务波动，操作未保存，已恢复原状态，请再试一次');
    }
  };

  const handleTogglePinItem = async (item: RadarItemDto) => {
    const nextPinned: boolean = !item.pinned;
    if (nextPinned) {
      const minOrder: number =
        pinnedOrderRef.current.size > 0
          ? Math.min(...Array.from(pinnedOrderRef.current.values()))
          : 0;
      pinnedOrderRef.current.set(item.id, minOrder - 1);
    } else {
      pinnedOrderRef.current.delete(item.id);
    }
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      const patch = (list: RadarItemDto[]): RadarItemDto[] =>
        list.map((x: RadarItemDto) => (x.id === item.id ? { ...x, pinned: nextPinned } : x));
      return {
        ...prev,
        standup: item.section === 'standup' ? patch(prev.standup) : prev.standup,
        todos: item.section === 'todo' ? patch(prev.todos) : prev.todos,
      };
    });
    try {
      await radarApi.updateRadarItem(item.id, { pinned: nextPinned });
    } catch (error) {
      logger.error('更新置顶状态失败', error);
      await loadBoard(true);
    }
  };

  const handleTogglePinTopic = async (topic: TopicDto) => {
    const nextPinned: boolean = !topic.pinned;
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      return {
        ...prev,
        topics: prev.topics.map((t: TopicDto) =>
          t.id === topic.id ? { ...t, pinned: nextPinned } : t,
        ),
      };
    });
    try {
      await radarApi.updateTopic(topic.id, { pinned: nextPinned });
    } catch (error) {
      logger.error('更新事项置顶失败', error);
      await loadBoard(true);
    }
  };

  const handleChangeTopicStatus = async (topic: TopicDto, nextStatus: TopicStatus) => {
    if (topic.status === nextStatus || updatingStatusTopicIds[topic.id]) return;
    const prevStatus: TopicStatus = topic.status;
    setUpdatingStatusTopicIds((prev: Record<string, boolean>) => ({ ...prev, [topic.id]: true }));
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      return {
        ...prev,
        topics: prev.topics.map((t: TopicDto) =>
          t.id === topic.id ? { ...t, status: nextStatus } : t,
        ),
      };
    });
    try {
      const updated: TopicDto = await radarApi.updateTopic(topic.id, { status: nextStatus });
      setBoard((prev: BoardResponse | null) => {
        if (!prev) return prev;
        return {
          ...prev,
          topics: prev.topics.map((t: TopicDto) =>
            t.id === updated.id ? { ...t, ...updated } : t,
          ),
        };
      });
      const labelMap: Record<TopicStatus, string> = {
        active: '推进中',
        blocked: '有卡点',
        on_hold: '已挂起',
        done: '已完结',
        suggested: '待确认',
      };
      toast.success(`已将「${topic.name}」改为${labelMap[nextStatus]}`);
    } catch (error) {
      logger.error('更新事项状态失败', error);
      setBoard((prev: BoardResponse | null) => {
        if (!prev) return prev;
        return {
          ...prev,
          topics: prev.topics.map((t: TopicDto) =>
            t.id === topic.id ? { ...t, status: prevStatus } : t,
          ),
        };
      });
      toast.error('更新事项状态失败，已恢复原状态，请重试');
    } finally {
      setUpdatingStatusTopicIds((prev: Record<string, boolean>) => {
        const next = { ...prev };
        delete next[topic.id];
        return next;
      });
    }
  };

  const handleJumpToTodoFromSearch = (item: RadarItemDto) => {
    setSearchQuery('');
    setActiveMainTab('board');
    setActiveSubTag('全部');
    if (item.done) {
      setActiveCategory(ARCHIVE_TAB);
    } else if (item.onHold) {
      setActiveCategory(ON_HOLD_TAB);
    } else {
      const cat: string = item.category || '日常协作';
      lastCategoryRef.current = cat;
      setActiveCategory(cat);
    }
  };

  const handleToggleDone = async (item: RadarItemDto) => {
    const nextDone: boolean = !item.done;
    const useCollapseAnim: boolean =
      activeMainTab === 'board' && searchQuery.trim().length === 0;

    if (nextDone) {
      if (exitingStages[item.id]) return;
      const prevPinned: boolean = Boolean(item.pinned);
      const prevOnHold: boolean = Boolean(item.onHold);
      const prevPinnedOrder: number | undefined = pinnedOrderRef.current.get(item.id);
      const restorePinnedOrder = () => {
        if (!prevPinned) return;
        const minOrder: number =
          pinnedOrderRef.current.size > 0
            ? Math.min(...Array.from(pinnedOrderRef.current.values()))
            : 0;
        pinnedOrderRef.current.set(item.id, prevPinnedOrder ?? minOrder - 1);
      };

      if (useCollapseAnim) {
        scheduleExitCollapse(item.id, true, () => {
          applyLocalDone(item, true);
        });
      } else {
        applyLocalDone(item, true);
      }

      try {
        await radarApi.updateRadarItem(item.id, { done: true });
        if (item.topicId) {
          void refreshTopicsSilently();
        }
        showBanner(`已归档「${item.title}」`, async () => {
          clearExitAnim(item.id);
          restorePinnedOrder();
          applyLocalDone(item, false, { onHold: prevOnHold, pinned: prevPinned });
          if (useCollapseAnim) {
            triggerEnterAnim(item.id);
          }
          await radarApi.updateRadarItem(item.id, {
            done: false,
            onHold: prevOnHold,
            pinned: prevPinned,
          });
          if (item.topicId) {
            void refreshTopicsSilently();
          }
        });
      } catch (error) {
        logger.error('同步归档状态失败', error);
        clearExitAnim(item.id);
        restorePinnedOrder();
        applyLocalDone(item, false, { onHold: prevOnHold, pinned: prevPinned });
        if (useCollapseAnim) {
          triggerEnterAnim(item.id);
        }
        setErrorMsg('同步归档状态失败，请重试');
        toast.error('网络或云端服务波动，操作未保存，已恢复原状态，请再试一次');
      }
      return;
    }

    // Restore from archive back to active list
    if (exitingStages[item.id]) return;
    if (useCollapseAnim && isArchiveView) {
      scheduleExitCollapse(item.id, false, () => {
        applyLocalDone(item, false);
      });
    } else {
      clearExitAnim(item.id);
      applyLocalDone(item, false);
    }
    try {
      await radarApi.updateRadarItem(item.id, { done: false });
      if (item.topicId) {
        void refreshTopicsSilently();
      }
      showBanner(`已恢复「${item.title}」`, async () => {
        clearExitAnim(item.id);
        applyLocalDone(item, true);
        if (useCollapseAnim) {
          triggerEnterAnim(item.id);
        }
        await radarApi.updateRadarItem(item.id, { done: true });
        if (item.topicId) {
          void refreshTopicsSilently();
        }
      });
    } catch (error) {
      logger.error('恢复未完成状态失败', error);
      clearExitAnim(item.id);
      applyLocalDone(item, true);
      setErrorMsg('恢复未完成状态失败，请重试');
      toast.error('网络或云端服务波动，操作未保存，已恢复原状态，请再试一次');
    }
  };

  const handleEditItem = async (id: string, payload: UpdateRadarItemRequest) => {
    const prevItem: RadarItemDto | undefined =
      board?.standup.find((x: RadarItemDto) => x.id === id) ??
      board?.todos.find((x: RadarItemDto) => x.id === id);

    const updated: RadarItemDto = await radarApi.updateRadarItem(id, payload);

    const patchBoardItem = (nextItem: RadarItemDto) => {
      setBoard((prev: BoardResponse | null) => {
        if (!prev) return prev;
        const nextCats: string[] =
          nextItem.section === 'todo' &&
          nextItem.category &&
          !prev.categories.includes(nextItem.category)
            ? [...prev.categories, nextItem.category]
            : prev.categories;
        return {
          ...prev,
          categories: nextCats,
          standup:
            nextItem.section === 'standup'
              ? prev.standup.map((x: RadarItemDto) => (x.id === id ? nextItem : x))
              : prev.standup,
          todos:
            nextItem.section === 'todo'
              ? prev.todos.map((x: RadarItemDto) => (x.id === id ? nextItem : x))
              : prev.todos,
        };
      });
    };

    patchBoardItem(updated);
    setEditingItem(null);

    if (prevItem) {
      const revertPayload: UpdateRadarItemRequest = {
        title: prevItem.title,
        category: prevItem.category,
        subTag: prevItem.subTag,
        priority: prevItem.priority,
        dueDate: prevItem.dueDate,
        prepare: prevItem.prepare,
        askWho: prevItem.askWho,
        topicId: prevItem.topicId,
      };
      showBanner(`已更新「${updated.title}」`, async () => {
        const reverted: RadarItemDto = await radarApi.updateRadarItem(id, revertPayload);
        patchBoardItem(reverted);
      });
    }
  };

  const handleAddStandup = async () => {
    const title: string = standupInput.trim();
    if (!title || submittingStandup) return;
    setSubmittingStandup(true);
    try {
      const created: RadarItemDto = await radarApi.createRadarItem({
        section: 'standup',
        title,
        category: '个人备忘',
        subTag: '早会',
        priority: 'high',
      });
      setBoard((prev: BoardResponse | null) =>
        prev ? { ...prev, standup: [created, ...prev.standup] } : prev,
      );
      setStandupInput('');
    } catch (error) {
      logger.error('添加早会事项失败', error);
      setErrorMsg('保存早会事项失败，请重试');
    } finally {
      setSubmittingStandup(false);
    }
  };

  const handleCreateTodo = async (payload: CreateRadarItemRequest) => {
    const created: RadarItemDto = await radarApi.createRadarItem(payload);
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      const nextCats: string[] =
        created.category && !prev.categories.includes(created.category)
          ? [...prev.categories, created.category]
          : prev.categories;
      return {
        ...prev,
        categories: nextCats,
        todos: [created, ...prev.todos],
      };
    });
    if (payload.topicId) {
      void refreshTopicsSilently();
    }
    setCreateTodoDefaults(null);
  };

  const handleDeleteItem = async (item: RadarItemDto) => {
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      return {
        ...prev,
        standup: prev.standup.filter((x: RadarItemDto) => x.id !== item.id),
        todos: prev.todos.filter((x: RadarItemDto) => x.id !== item.id),
      };
    });
    try {
      await radarApi.deleteRadarItem(item.id);
      showBanner(`已删除「${item.title}」`, async () => {
        const restored: RadarItemDto = await radarApi.restoreRadarItem({
          itemKey: item.itemKey,
          section: item.section,
          title: item.title,
          category: item.category,
          subTag: item.subTag,
          priority: item.priority,
          dueDate: item.dueDate,
          prepare: item.prepare,
          askWho: item.askWho,
          isSelfPromise: item.isSelfPromise,
          sourceLabel: item.sourceLabel,
          sourceUrl: item.sourceUrl,
          sourceContext: item.sourceContext,
          sourceImages: item.sourceImages,
          topicId: item.topicId,
          done: item.done,
          onHold: item.onHold,
          createdDate: item.createdDate,
        });
        setBoard((prev: BoardResponse | null) => {
          if (!prev) return prev;
          return {
            ...prev,
            standup: restored.section === 'standup' ? [restored, ...prev.standup] : prev.standup,
            todos: restored.section === 'todo' ? [restored, ...prev.todos] : prev.todos,
          };
        });
      });
    } catch (error) {
      logger.error('删除条目失败', error);
      await loadBoard(true);
    }
  };

  // Category CRUD handlers
  const handleCreateCatTab = async () => {
    const clean: string = newCatTabName.trim();
    if (!clean) return;
    try {
      const res: CategoriesResponse = await radarApi.createCategory({ name: clean });
      setBoard((prev: BoardResponse | null) =>
        prev ? { ...prev, categories: res.categories } : prev,
      );
      setNewCatTabName('');
      setAddingCatTab(false);
      setPinnedEmptyCat(clean);
      lastCategoryRef.current = clean;
      setActiveCategory(clean);
      setActiveSubTag('全部');
    } catch (error) {
      logger.error('新增分组失败', error);
      setErrorMsg('新增分组失败，请重试');
    }
  };

  const handleSaveRenameCat = async (oldName: string) => {
    const cleanNew: string = editingCatValue.trim();
    setEditingCat(null);
    if (!cleanNew || cleanNew === oldName) return;

    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      const nextCats: string[] = [];
      for (const c of prev.categories) {
        const mapped: string = c === oldName ? cleanNew : c;
        if (!nextCats.includes(mapped)) nextCats.push(mapped);
      }
      return {
        ...prev,
        categories: nextCats,
        todos: prev.todos.map((t: RadarItemDto) =>
          t.category === oldName ? { ...t, category: cleanNew } : t,
        ),
      };
    });
    if (activeCategory === oldName) {
      setActiveCategory(cleanNew);
    }
    if (lastCategoryRef.current === oldName) {
      lastCategoryRef.current = cleanNew;
    }

    try {
      const res: CategoriesResponse = await radarApi.renameCategory(oldName, { newName: cleanNew });
      setBoard((prev: BoardResponse | null) =>
        prev ? { ...prev, categories: res.categories } : prev,
      );
    } catch (error) {
      logger.error('重命名分组失败', error);
      await loadBoard(true);
    }
  };

  const handleDeleteCat = async (name: string) => {
    if (categories.length <= 1) {
      setErrorMsg('至少保留一个待办分组');
      return;
    }
    try {
      const res: DeleteCategoryResponse = await radarApi.deleteCategory(name);
      const movedSet = new Set<string>(res.movedItemIds);
      setBoard((prev: BoardResponse | null) => {
        if (!prev) return prev;
        return {
          ...prev,
          categories: res.categories,
          todos: prev.todos.map((t: RadarItemDto) =>
            movedSet.has(t.id) ? { ...t, category: res.fallbackCategory } : t,
          ),
        };
      });
      if (activeCategory === name) {
        setActiveCategory('全部');
        setActiveSubTag('全部');
      }
      if (lastCategoryRef.current === name) {
        lastCategoryRef.current = '全部';
      }

      const movedCount: number = res.movedItemIds.length;
      const msg: string =
        movedCount > 0
          ? `已删除分组「${res.removedName}」，${movedCount} 条待办已移入「${res.fallbackCategory}」`
          : `已删除分组「${res.removedName}」`;

      showBanner(msg, async () => {
        const restored: CategoriesResponse = await radarApi.restoreCategory({
          name: res.removedName,
          index: res.removedIndex,
          itemIds: res.movedItemIds,
        });
        setBoard((prev: BoardResponse | null) => {
          if (!prev) return prev;
          return {
            ...prev,
            categories: restored.categories,
            todos: prev.todos.map((t: RadarItemDto) =>
              movedSet.has(t.id) ? { ...t, category: res.removedName } : t,
            ),
          };
        });
      });
    } catch (error) {
      logger.error('删除分组失败', error);
      setErrorMsg('删除分组失败，请重试');
    }
  };

  // Per-item category switch & inline create
  const handleChangeItemCategory = async (item: RadarItemDto, targetCat: string) => {
    setOpenMenuItemId(null);
    setMenuCreatingCat(false);
    setMenuNewCatName('');
    if (item.category === targetCat) return;

    const prevCat: string = item.category;
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      const nextCats: string[] = prev.categories.includes(targetCat)
        ? prev.categories
        : [...prev.categories, targetCat];
      return {
        ...prev,
        categories: nextCats,
        todos: prev.todos.map((t: RadarItemDto) =>
          t.id === item.id ? { ...t, category: targetCat } : t,
        ),
      };
    });

    try {
      await radarApi.updateRadarItem(item.id, { category: targetCat });
    } catch (error) {
      logger.error('切换分组失败', error);
      setBoard((prev: BoardResponse | null) =>
        prev
          ? {
              ...prev,
              todos: prev.todos.map((t: RadarItemDto) =>
                t.id === item.id ? { ...t, category: prevCat } : t,
              ),
            }
          : prev,
      );
    }
  };

  const handleMenuCreateAndMove = async (item: RadarItemDto) => {
    const clean: string = menuNewCatName.trim();
    if (!clean) return;
    try {
      const catRes: CategoriesResponse = await radarApi.createCategory({ name: clean });
      setBoard((prev: BoardResponse | null) =>
        prev ? { ...prev, categories: catRes.categories } : prev,
      );
      await handleChangeItemCategory(item, clean);
    } catch (error) {
      logger.error('新建并移入分组失败', error);
      setErrorMsg('新建分组失败，请重试');
    }
  };

  const renderContextBox = (item: RadarItemDto) => {
    if (!item.sourceContext || !expandedContextIds.includes(item.id)) {
      return null;
    }
    const lines: string[] = item.sourceContext
      .split('\n')
      .map((ln: string) => ln.trim())
      .filter((ln: string) => ln.length > 0);
    return (
      <div
        onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
        className="mt-2.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs"
      >
        <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
          <span className="font-medium text-[#1E293B]">原始对话上下文</span>
          {item.sourceUrl ? (
            <a
              href={toLingxiUrl(item.sourceUrl)}
              target={shouldOpenBlank(item.sourceUrl) ? '_blank' : undefined}
              rel={shouldOpenBlank(item.sourceUrl) ? 'noopener noreferrer' : undefined}
              className="text-[#2563EB] hover:underline"
            >
              去灵犀打开会话
            </a>
          ) : null}
        </div>
        <div className="space-y-1">
          {lines.map((line: string, idx: number) => {
            const isHit: boolean = line.startsWith('[HIT]');
            const displayText: string = isHit ? line.slice(5).trim() : line;
            return (
              <div
                key={`${item.id}-ctx-${idx}`}
                className={
                  isHit
                    ? 'min-w-0 rounded-r border-l-2 border-[#2563EB] bg-white px-2 py-1 text-[#1E293B] break-words [overflow-wrap:anywhere]'
                    : 'min-w-0 px-2 py-0.5 text-[#64748B] break-words [overflow-wrap:anywhere]'
                }
              >
                {renderRichText(displayText, { toLingxiUrl, shouldOpenBlank })}
              </div>
            );
          })}
        </div>
        {item.sourceImages.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#E2E8F0] pt-2">
            <span className="text-[11px] font-medium text-[#64748B]">关联图片（点击查看）：</span>
            {item.sourceImages.map((img: RadarImageRef, idx: number) => (
              <button
                key={`${item.id}-ctx-img-${img.key}-${idx}`}
                type="button"
                onClick={() => openImageLightbox(item.sourceImages, idx)}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#BFDBFE] bg-white px-2 py-0.5 text-[11px] text-[#2563EB] transition hover:bg-[#EFF6FF]"
              >
                <ImageIcon className="h-3 w-3" />
                <span>
                  图片 {idx + 1}
                  {img.time || img.sender
                    ? ` · ${[img.time ? img.time.slice(-5) : '', img.sender].filter(Boolean).join(' ')}`
                    : ''}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const coreGroups: CoreGroupInfo[] = board?.meta.coreGroups ?? [];

  const handleAssignTodoTopic = async (todoId: string, topicId: string | null) => {
    const prevTopicId = board?.todos.find((x: RadarItemDto) => x.id === todoId)?.topicId ?? null;
    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      return {
        ...prev,
        todos: prev.todos.map((x: RadarItemDto) => (x.id === todoId ? { ...x, topicId } : x)),
      };
    });
    try {
      await radarApi.updateRadarItem(todoId, { topicId });
    } catch (error) {
      logger.error('关联待办事项失败', error);
      setBoard((prev: BoardResponse | null) => {
        if (!prev) return prev;
        return {
          ...prev,
          todos: prev.todos.map((x: RadarItemDto) =>
            x.id === todoId ? { ...x, topicId: prevTopicId } : x,
          ),
        };
      });
      toast.error('网络或云端服务波动，待办关联未保存，已恢复原归属');
    }
  };

  const handleConfirmSuggestedTopic = async (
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
  ) => {
    await radarApi.updateTopic(id, payload);
    await loadBoard(true);
    setActiveMainTab('topics');
    setSelectedTopicId(id);
  };

  const handleMergeSuggestedTopic = async (sourceId: string, targetTopicId: string) => {
    const merged: TopicDto = await radarApi.mergeTopic(sourceId, { targetTopicId });
    await loadBoard(true);
    setSelectedTopicId(merged.id);
  };

  const handleDeleteSuggestedTopic = async (id: string) => {
    await radarApi.deleteTopic(id);
    await loadBoard(true);
  };

  const handleReorderTopic = async (payload: ReorderTopicRequest) => {
    const currentBoard = board;
    if (!currentBoard) return;
    const prevTopics = currentBoard.topics;
    const targetTopic = prevTopics.find((t: TopicDto) => t.id === payload.topicId);
    if (!targetTopic) return;

    const oldParentId = targetTopic.parentId ?? null;
    const nextParentId =
      payload.parentId !== undefined ? payload.parentId : oldParentId;
    const nextPinned =
      typeof payload.pinned === 'boolean' ? payload.pinned : targetTopic.pinned;

    setBoard((prev: BoardResponse | null) => {
      if (!prev) return prev;
      const updatedTopics = prev.topics.map((t: TopicDto) =>
        t.id === payload.topicId
          ? { ...t, parentId: nextParentId, pinned: nextPinned }
          : t,
      );

      const formalIds = new Set(
        updatedTopics
          .filter((t: TopicDto) => t.status !== 'suggested')
          .map((t: TopicDto) => t.id),
      );
      const getEffectiveParent = (t: TopicDto): string | null =>
        t.parentId && formalIds.has(t.parentId) ? t.parentId : null;

      const bucketTopics = updatedTopics.filter(
        (t: TopicDto) =>
          t.status !== 'suggested' && getEffectiveParent(t) === nextParentId,
      );
      const bucketMap = new Map<string, TopicDto>(
        bucketTopics.map((t: TopicDto) => [t.id, t]),
      );

      const cleanOrdered = Array.from(
        new Set(payload.orderedIds.filter((id: string) => bucketMap.has(id))),
      );
      if (bucketMap.has(payload.topicId) && !cleanOrdered.includes(payload.topicId)) {
        cleanOrdered.push(payload.topicId);
      }

      const movedAcrossBucket = oldParentId !== nextParentId;
      const baseIds = bucketTopics
        .filter((t: TopicDto) => !movedAcrossBucket || t.id !== payload.topicId)
        .map((t: TopicDto) => t.id);

      const cleanWithoutMoved = movedAcrossBucket
        ? cleanOrdered.filter((id: string) => id !== payload.topicId)
        : cleanOrdered;
      const replaceSet = new Set<string>(cleanWithoutMoved);
      let cursor = 0;
      const mergedIds: string[] = baseIds.map((id: string) =>
        replaceSet.has(id) ? cleanWithoutMoved[cursor++] : id,
      );
      for (const extraId of cleanWithoutMoved) {
        if (!mergedIds.includes(extraId)) {
          mergedIds.push(extraId);
        }
      }
      if (!mergedIds.includes(payload.topicId) && bucketMap.has(payload.topicId)) {
        const movedIdx = cleanOrdered.indexOf(payload.topicId);
        let inserted = false;
        for (let i = movedIdx - 1; i >= 0; i -= 1) {
          const pos = mergedIds.indexOf(cleanOrdered[i]);
          if (pos !== -1) {
            mergedIds.splice(pos + 1, 0, payload.topicId);
            inserted = true;
            break;
          }
        }
        if (!inserted) {
          for (let i = movedIdx + 1; i < cleanOrdered.length; i += 1) {
            const pos = mergedIds.indexOf(cleanOrdered[i]);
            if (pos !== -1) {
              mergedIds.splice(pos, 0, payload.topicId);
              inserted = true;
              break;
            }
          }
        }
        if (!inserted) {
          mergedIds.push(payload.topicId);
        }
      }

      // Sort mergedIds so pinned stays ahead inside the array cleanly matching UI expectation
      const pinnedMerged = mergedIds.filter((id: string) => bucketMap.get(id)?.pinned);
      const unpinnedMerged = mergedIds.filter((id: string) => !bucketMap.get(id)?.pinned);
      const finalBucketTopics = [...pinnedMerged, ...unpinnedMerged]
        .map((id: string) => bucketMap.get(id))
        .filter((t): t is TopicDto => Boolean(t));

      const bucketIdSet = new Set<string>(finalBucketTopics.map((t: TopicDto) => t.id));
      let outCursor = 0;
      const reorderedTopics: TopicDto[] = [];
      let insertedMovedPlaceholder = false;
      for (const item of updatedTopics) {
        if (bucketIdSet.has(item.id)) {
          if (outCursor < finalBucketTopics.length) {
            reorderedTopics.push(finalBucketTopics[outCursor++]);
          }
          if (item.id === payload.topicId) {
            insertedMovedPlaceholder = true;
          }
        } else {
          reorderedTopics.push(item);
        }
      }
      while (outCursor < finalBucketTopics.length) {
        reorderedTopics.push(finalBucketTopics[outCursor++]);
      }
      if (!insertedMovedPlaceholder && !reorderedTopics.some((t) => t.id === payload.topicId)) {
        const movedTopic = bucketMap.get(payload.topicId);
        if (movedTopic) reorderedTopics.push(movedTopic);
      }

      return {
        ...prev,
        topics: reorderedTopics,
      };
    });

    try {
      await radarApi.reorderTopic(payload);
    } catch (error) {
      logger.error('保存事项排序失败', error);
      setBoard((prev: BoardResponse | null) =>
        prev ? { ...prev, topics: prevTopics } : prev,
      );
      toast.error('排序或目录变更保存失败，已恢复原位置');
    }
  };

  const isTopicsSplitViewport: boolean =
    !loading &&
    searchQuery.trim().length === 0 &&
    activeMainTab === 'topics' &&
    topicViewMode === 'split';

  return (
    <div
      className={`${
        isTopicsSplitViewport
          ? 'min-h-screen pb-24 lg:h-screen lg:overflow-hidden lg:pb-0'
          : 'min-h-screen pb-24'
      } ${
        showAiWorkbench ? 'lg:pr-[400px] xl:pr-[440px]' : ''
      } overflow-x-clip bg-[#F8FAFC] text-[#1E293B] antialiased transition-[padding] duration-200`}
    >
      <div
        className={`mx-auto max-w-5xl px-4 sm:px-6 ${
          isTopicsSplitViewport
            ? 'py-6 sm:py-8 lg:flex lg:h-full lg:flex-col lg:py-3'
            : 'py-6 sm:py-8'
        }`}
      >
        {/* Header */}
        <header
          className={`flex flex-wrap items-end justify-between gap-3 border-b border-[#E2E8F0] ${
            isTopicsSplitViewport
              ? 'mb-6 pb-4 lg:mb-2.5 lg:shrink-0 lg:pb-2.5'
              : 'mb-6 pb-4'
          }`}
        >
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[#1E293B]">
              早会与待办看板
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#64748B] tabular-nums">
              <span>最近归档：{board?.meta.lastRunDisplay || '尚未同步'}</span>
              {board?.meta.windowLabel ? <span>时间窗：{board.meta.windowLabel}</span> : null}
              <button
                type="button"
                onClick={() => setShowGroups((v: boolean) => !v)}
                className="cursor-pointer text-[#2563EB] hover:underline"
              >
                核心群覆盖：{coreGroups.length} 个（{showGroups ? '收起' : '查看'}）
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              title={showAiWorkbench ? '收起 AI 工作台' : '展开 AI 工作台'}
              onClick={() => setShowAiWorkbench((v: boolean) => !v)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition ${
                showAiWorkbench
                  ? 'border-[#2563EB] bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
                  : 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB] hover:bg-[#DBEAFE]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI 工作台</span>
            </button>
            <button
              type="button"
              onClick={() => setShowLlmModal(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#64748B] transition hover:bg-[#F1F5F9] hover:text-[#1E293B]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>模型设置</span>
            </button>
            <button
              type="button"
              onClick={() => void loadBoard(true)}
              disabled={refreshing}
              className="cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#64748B] transition hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-50"
            >
              {refreshing ? '刷新中...' : '刷新视图'}
            </button>
            <button
              type="button"
              onClick={() => void handleTriggerFeishuSync()}
              disabled={triggeringSync || isRemoteSyncActive}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  triggeringSync || isRemoteSyncActive ? 'animate-spin' : ''
                }`}
              />
              <span>{isRemoteSyncActive ? '飞书同步中...' : '同步飞书'}</span>
            </button>
          </div>
        </header>

        {syncNotice ? (
          <div
            className={`${isTopicsSplitViewport ? 'mb-4 lg:mb-2.5 lg:shrink-0' : 'mb-4'} flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
              syncNotice.type === 'success'
                ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
                : syncNotice.type === 'error'
                  ? 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]'
                  : 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
            }`}
          >
            <span>{syncNotice.text}</span>
            <button
              type="button"
              aria-label="关闭同步提示"
              onClick={() => setSyncNotice(null)}
              className="cursor-pointer opacity-75 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {errorMsg ? (
          <div className={`${isTopicsSplitViewport ? 'mb-4 lg:mb-2.5 lg:shrink-0' : 'mb-4'} flex items-center justify-between rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]`}>
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg('')} className="cursor-pointer">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Core Groups Drawer */}
        {showGroups ? (
          <section className={`${isTopicsSplitViewport ? 'mb-5 lg:mb-2.5 lg:shrink-0' : 'mb-5'} rounded-lg border border-[#E2E8F0] bg-white px-4 py-3`}>
            <div className="mb-2 text-xs font-semibold text-[#64748B]">
              本次自动纳入扫描的核心群聊（支持新版本群自动发现）
            </div>
            <div className="flex flex-wrap gap-2">
              {coreGroups.length === 0 ? (
                <span className="text-xs text-[#64748B]">暂无记录</span>
              ) : (
                coreGroups.map((g: CoreGroupInfo) => (
                  <span
                    key={`${g.name}-${g.reason}`}
                    className="inline-flex items-center gap-1.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-xs"
                  >
                    <span>{g.name}</span>
                    <span className="text-[11px] text-[#64748B]">{g.reason}</span>
                  </span>
                ))
              )}
            </div>
          </section>
        ) : null}

        {/* Primary Module Tabs + Global Search */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2.5 border-b border-[#E2E8F0] pb-1.5 sm:pb-0 ${
            isTopicsSplitViewport ? 'mb-4 lg:mb-2.5 lg:shrink-0' : 'mb-4'
          }`}
        >
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setActiveMainTab('board');
              }}
              className={`cursor-pointer border-b-2 px-1 pb-2.5 text-sm font-semibold transition ${
                activeMainTab === 'board' && !searchQuery.trim()
                  ? 'border-[#2563EB] text-[#2563EB]'
                  : 'border-transparent text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              早会与待办
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setActiveMainTab('topics');
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-1 pb-2.5 text-sm font-semibold transition ${
                activeMainTab === 'topics' && !searchQuery.trim()
                  ? 'border-[#2563EB] text-[#2563EB]'
                  : 'border-transparent text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              <span>事项进度</span>
              <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] font-medium text-[#475569] tabular-nums">
                {ongoingTopicsCount}
              </span>
              {suggestedTopics.length > 0 ? (
                <span className="rounded bg-[#FFFBEB] px-1.5 py-0.5 text-[11px] font-medium text-[#B45309] tabular-nums">
                  +{suggestedTopics.length} 待确认
                </span>
              ) : null}
            </button>
          </div>

          <div className="relative w-full pb-1 sm:w-64 sm:pb-1.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                if (e.key === 'Escape') {
                  setSearchQuery('');
                  searchInputRef.current?.blur();
                }
              }}
              placeholder="搜索早会 / 待办 / 事项... (Ctrl+K)"
              className="h-8 w-full rounded-md border border-[#E2E8F0] bg-white py-1 pr-7 pl-8 text-xs text-[#1E293B] outline-none placeholder:text-[#94A3B8] focus:border-[#2563EB]"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-[#94A3B8] hover:text-[#1E293B]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Suggested New Topics Banner */}
        {suggestedTopics.length > 0 && !dismissSuggestBanner ? (
          <div className={`${isTopicsSplitViewport ? 'mb-4 lg:mb-2.5 lg:shrink-0' : 'mb-4'} flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2 text-xs text-[#92400E]`}>
            <span>
              飞书同步识别到 <strong>{suggestedTopics.length}</strong> 个新专项（
              {suggestedTopics
                .slice(0, 3)
                .map((t: TopicDto) => t.name)
                .join('、')}
              {suggestedTopics.length > 3 ? ' 等' : ''}），请确认是否纳入追踪或合并。
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowSuggestModal(true)}
                className="cursor-pointer rounded bg-[#D97706] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#B45309]"
              >
                去确认
              </button>
              <button
                type="button"
                aria-label="暂不提示"
                onClick={() => setDismissSuggestBanner(true)}
                className="cursor-pointer p-0.5 text-[#B45309] hover:text-[#78350F]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        {loading ? (
          <div className="rounded-lg border border-[#E2E8F0] bg-white p-8 text-center text-sm text-[#64748B]">
            正在加载云端早会与待办数据...
          </div>
        ) : searchQuery.trim().length > 0 ? (
          <SearchResultsPanel
            query={searchQuery}
            standupItems={standupItems}
            todoItems={todoItems}
            topics={formalTopics}
            topicNameById={topicNameById}
            expandedContextIds={expandedContextIds}
            onCloseSearch={() => setSearchQuery('')}
            onToggleDone={handleToggleDone}
            onToggleHold={handleToggleHold}
            onTogglePinItem={handleTogglePinItem}
            onEditItem={(item: RadarItemDto) => setEditingItem(item)}
            onDeleteItem={handleDeleteItem}
            onToggleContext={toggleContext}
            onOpenImage={(imgs: RadarImageRef[], index: number) => openImageLightbox(imgs, index)}
            onJumpToTodoItem={handleJumpToTodoFromSearch}
            onJumpToTopic={(topicId: string) => {
              setSearchQuery('');
              setSelectedTopicId(topicId);
              setActiveMainTab('topics');
            }}
            onTogglePinTopic={handleTogglePinTopic}
            toLingxiUrl={toLingxiUrl}
            shouldOpenBlank={shouldOpenBlank}
          />
        ) : activeMainTab === 'topics' ? (
          <div className={isTopicsSplitViewport ? 'lg:flex lg:min-h-0 lg:flex-1 lg:flex-col' : ''}>
            <TopicProgressPanel
              topics={topics}
              todos={todoItems}
              categories={categories}
              selectedTopicId={selectedTopicId}
              onSelectTopicId={setSelectedTopicId}
              onBoardRefresh={refreshBoardSilently}
              onToggleTodo={handleToggleDone}
              onToggleHoldTodo={handleToggleHold}
              onEditTodo={(item: RadarItemDto) => setEditingItem(item)}
              onOpenCreateTodoForTopic={(tp: TopicDto) =>
                setCreateTodoDefaults({
                  category: tp.category || '版本迭代',
                  subTag: tp.name.slice(0, 20),
                  dueDate: '待定',
                  topicId: tp.id,
                })
              }
              onAssignTodoTopic={handleAssignTodoTopic}
              onOpenImage={(imgs: RadarImageRef[], index: number) => openImageLightbox(imgs, index)}
              onOpenSuggestModal={() => setShowSuggestModal(true)}
              onTogglePinTopic={handleTogglePinTopic}
              onChangeTopicStatus={handleChangeTopicStatus}
              updatingStatusTopicIds={updatingStatusTopicIds}
              onReorderTopic={handleReorderTopic}
              onViewModeChange={setTopicViewMode}
              toLingxiUrl={toLingxiUrl}
              shouldOpenBlank={shouldOpenBlank}
            />
          </div>
        ) : (
          <>
            {/* Pinned Morning Standup Section (active items only; completed go to Archived tab) */}
            <section className="mb-6 rounded-lg border border-[#BFDBFE] border-t-[3px] border-t-[#2563EB] bg-white p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-[#1E293B]">早会</h2>
                  <span className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 text-xs font-medium text-[#2563EB] tabular-nums">
                    {activeStandup.length} 条待同步
                  </span>
                </div>
              </div>

              <div>
                {activeStandup.length === 0 ? (
                  <div className="rounded-md border border-dashed border-[#E2E8F0] p-4 text-center text-xs text-[#64748B]">
                    早会待办已全部完成归档，可在下方随时补充。
                  </div>
                ) : (
                  activeStandup.map((item: RadarItemDto) => {
                    const exitStage: ExitAnimStage | undefined = exitingStages[item.id];
                    const isCheckedAnim: boolean = exitStage === 'checked';
                    const isCollapsing: boolean = exitStage === 'collapsing';
                    const isExiting: boolean = Boolean(exitStage);
                    const isEntering: boolean = enteringIds.includes(item.id);
                    const isRestoredHighlight: boolean = restoredHighlightIds.includes(item.id);
                    const isZeroHeight: boolean = isCollapsing || isEntering;
                    const isExpanded: boolean = expandedContextIds.includes(item.id);
                    return (
                      <div
                        key={item.id}
                        className={`grid transition-[grid-template-rows,margin,opacity] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                          isZeroHeight
                            ? 'pointer-events-none mb-0 grid-rows-[0fr] opacity-0'
                            : 'mb-2 grid-rows-[1fr] opacity-100 last:mb-0'
                        }`}
                      >
                        <div className="min-h-0 overflow-hidden">
                          <div
                            onClick={() => void handleToggleDone(item)}
                            className={`min-w-0 cursor-pointer rounded-md border px-3 py-2 transition-[transform,background-color,border-color] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                              isCheckedAnim || isCollapsing
                                ? 'border-[#BBF7D0] bg-[#F0FDF4]'
                                : isRestoredHighlight
                                  ? 'border-[#93C5FD] bg-[#EFF6FF]'
                                  : 'border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#CBD5E1]'
                            } ${item.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''} ${
                              isCollapsing ? 'translate-x-5 scale-[0.985]' : 'translate-x-0 scale-100'
                            } ${isExiting ? 'pointer-events-none' : ''}`}
                          >
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                <input
                                  type="checkbox"
                                  checked={item.done || isExiting}
                                  onClick={(e: React.MouseEvent<HTMLInputElement>) =>
                                    e.stopPropagation()
                                  }
                                  onChange={() => void handleToggleDone(item)}
                                  className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[#2563EB]"
                                />
                                <span className="mt-0.5 hidden shrink-0 rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#64748B] sm:inline-block">
                                  {item.category || '个人备忘'}
                                </span>
                                <span
                                  className={`min-w-0 flex-1 whitespace-pre-line break-words [overflow-wrap:anywhere] text-sm leading-relaxed transition-colors duration-200 ${
                                    item.done || isExiting
                                      ? 'text-[#64748B] line-through'
                                      : 'text-[#1E293B]'
                                  }`}
                                >
                                  {renderRichText(item.title, { toLingxiUrl, shouldOpenBlank })}
                                </span>
                              </div>
                          <div
                            className="flex shrink-0 flex-wrap items-center justify-between gap-2 pl-6 text-xs sm:justify-end sm:pl-0 sm:pt-0.5"
                            onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
                          >
                            <span className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#64748B] sm:hidden">
                              {item.category || '个人备忘'}
                            </span>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                              <button
                                type="button"
                                title={item.pinned ? '取消置顶' : '置顶'}
                                onClick={() => void handleTogglePinItem(item)}
                                className={`cursor-pointer p-0.5 transition ${
                                  item.pinned
                                    ? 'text-[#2563EB]'
                                    : 'text-[#94A3B8] hover:text-[#2563EB]'
                                }`}
                              >
                                <Pin
                                  className={`h-3.5 w-3.5 ${item.pinned ? 'fill-[#2563EB]' : ''}`}
                                />
                              </button>
                              {item.sourceImages.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => openImageLightbox(item.sourceImages, 0)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                                >
                                  <ImageIcon className="h-3 w-3" />
                                  <span>
                                    {item.sourceImages.length > 1
                                      ? `图片 (${item.sourceImages.length})`
                                      : '图片'}
                                  </span>
                                </button>
                              ) : null}
                              {item.sourceContext ? (
                                <button
                                  type="button"
                                  onClick={() => toggleContext(item.id)}
                                  className="cursor-pointer text-[#2563EB] hover:underline"
                                >
                                  {isExpanded ? '收起原文' : '看原文'}
                                </button>
                              ) : null}
                              {item.sourceUrl ? (
                                <a
                                  href={toLingxiUrl(item.sourceUrl)}
                                  target={shouldOpenBlank(item.sourceUrl) ? '_blank' : undefined}
                                  rel={shouldOpenBlank(item.sourceUrl) ? 'noopener noreferrer' : undefined}
                                  className="text-[#2563EB] hover:underline"
                                >
                                  来源
                                </a>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => setEditingItem(item)}
                                className="cursor-pointer text-[#64748B] hover:text-[#2563EB]"
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                title="暂时挂起，稍后处理"
                                onClick={() => void handleToggleHold(item)}
                                className="cursor-pointer text-[#B45309] hover:underline"
                              >
                                挂起
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteItem(item)}
                                className="cursor-pointer text-[#94A3B8] hover:text-[#DC2626]"
                              >
                                删除
                              </button>
                            </div>
                          </div>
                        </div>
                        {renderContextBox(item)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-3 flex items-start gap-2 border-t border-[#E2E8F0] pt-3">
                <textarea
                  rows={2}
                  value={standupInput}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setStandupInput(e.target.value)
                  }
                  onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleAddStandup();
                    }
                  }}
                  placeholder="记一条早会要同步的待办（Enter 保存，Shift+Enter 换行）"
                  className="flex-1 resize-y rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm leading-relaxed text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                />
                <button
                  type="button"
                  onClick={() => void handleAddStandup()}
                  disabled={submittingStandup || !standupInput.trim()}
                  className="h-9 shrink-0 cursor-pointer rounded-md bg-[#2563EB] px-3.5 text-xs font-medium text-white transition hover:bg-[#1D4ED8] disabled:opacity-50"
                >
                  添加
                </button>
              </div>
            </section>

            {/* Main Todo List Section */}
            <section>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-[#1E293B]">待办清单</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setManagingCats((v: boolean) => !v);
                      setEditingCat(null);
                    }}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                      managingCats
                        ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
                        : 'border-[#E2E8F0] bg-white text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]'
                    }`}
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    {managingCats ? '完成管理' : '管理分组'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const defaultCat: string =
                        activeCategory !== '全部' &&
                        activeCategory !== ARCHIVE_TAB &&
                        activeCategory !== ON_HOLD_TAB
                          ? activeCategory
                          : categories[0] || '版本迭代';
                      setCreateTodoDefaults({
                        category: defaultCat,
                        subTag: activeSubTag !== '全部' ? activeSubTag : '常规',
                        dueDate: '待定',
                        topicId: null,
                      });
                    }}
                    className="cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#1E293B] hover:bg-[#F1F5F9]"
                  >
                    + 新建待办
                  </button>
                </div>
              </div>

              {/* Category Tabs (All + Custom Categories + Add + Archived) */}
              <div
                className={`mb-3 flex items-center gap-1.5 border-b border-[#E2E8F0] pb-2.5 ${
                  managingCats || addingCatTab || editingCat
                    ? 'flex-wrap'
                    : 'flex-nowrap overflow-x-auto sm:flex-wrap'
                }`}
              >
                {visibleCategoryCounts.map(({ name, count }: { name: string; count: number }) => {
                  const isSystemAll: boolean = name === '全部';
                  const isEditingThis: boolean = editingCat === name;

                  if (isEditingThis) {
                    return (
                      <div
                        key={name}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#2563EB] bg-white px-2 py-1"
                      >
                        <input
                          type="text"
                          autoFocus
                          value={editingCatValue}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setEditingCatValue(e.target.value)
                          }
                          onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                            if (e.key === 'Enter') void handleSaveRenameCat(name);
                            if (e.key === 'Escape') setEditingCat(null);
                          }}
                          onBlur={() => void handleSaveRenameCat(name)}
                          className="w-24 text-xs text-[#1E293B] outline-none"
                        />
                      </div>
                    );
                  }

                  return (
                    <div
                      key={name}
                      className={`inline-flex shrink-0 items-center rounded-md border transition ${
                        activeCategory === name
                          ? 'border-[#E2E8F0] bg-white text-[#2563EB]'
                          : 'border-transparent bg-transparent text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (pinnedEmptyCat && pinnedEmptyCat !== name) {
                            setPinnedEmptyCat('');
                          }
                          lastCategoryRef.current = name;
                          setActiveCategory(name);
                          setActiveSubTag('全部');
                        }}
                        className="cursor-pointer whitespace-nowrap px-2.5 py-1.5 text-xs font-medium tabular-nums"
                      >
                        {name} ({count})
                      </button>

                      {managingCats && !isSystemAll ? (
                        <span className="flex items-center gap-0.5 pr-1.5">
                          <button
                            type="button"
                            aria-label={`重命名 ${name}`}
                            onClick={() => {
                              setEditingCat(name);
                              setEditingCatValue(name);
                            }}
                            className="cursor-pointer rounded p-0.5 text-[#64748B] hover:bg-[#EFF6FF] hover:text-[#2563EB]"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`删除 ${name}`}
                            onClick={() => void handleDeleteCat(name)}
                            className="cursor-pointer rounded p-0.5 text-[#94A3B8] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ) : null}
                    </div>
                  );
                })}

                {/* Quick Add Category Tab */}
                {addingCatTab ? (
                  <div className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#2563EB] bg-white px-2 py-1">
                    <input
                      type="text"
                      autoFocus
                      value={newCatTabName}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setNewCatTabName(e.target.value)
                      }
                      onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                        if (e.key === 'Enter') void handleCreateCatTab();
                        if (e.key === 'Escape') {
                          setAddingCatTab(false);
                          setNewCatTabName('');
                        }
                      }}
                      placeholder="新分组名"
                      className="w-24 text-xs text-[#1E293B] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreateCatTab()}
                      className="cursor-pointer text-xs font-medium text-[#2563EB]"
                    >
                      确定
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingCatTab(false);
                        setNewCatTabName('');
                      }}
                      className="cursor-pointer text-[#94A3B8] hover:text-[#1E293B]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAddingCatTab(true)}
                    title="新增分组"
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-dashed border-[#CBD5E1] px-2.5 py-1 text-xs text-[#64748B] transition hover:border-[#2563EB] hover:text-[#2563EB]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    分组
                  </button>
                )}

                {/* Fixed On-Hold & Archived Tabs on the right */}
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={isOnHoldView}
                    title={isOnHoldView ? '再次点击返回上一分组' : '查看已挂起（暂不处理）'}
                    onClick={() => {
                      if (isOnHoldView) {
                        const prevCat: string = lastCategoryRef.current;
                        const prevVisible: boolean = visibleCategoryCounts.some(
                          (c: { name: string; count: number }) => c.name === prevCat,
                        );
                        const targetCat: string =
                          prevCat !== ARCHIVE_TAB && prevCat !== ON_HOLD_TAB && prevVisible
                            ? prevCat
                            : '全部';
                        setActiveCategory(targetCat);
                        setActiveSubTag('全部');
                        return;
                      }
                      if (activeCategory !== ARCHIVE_TAB && activeCategory !== ON_HOLD_TAB) {
                        lastCategoryRef.current = activeCategory;
                      }
                      setActiveCategory(ON_HOLD_TAB);
                      setActiveSubTag('全部');
                    }}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-medium tabular-nums transition ${
                      isOnHoldView
                        ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]'
                        : 'border-transparent bg-transparent text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]'
                    }`}
                  >
                    <PauseCircle className="h-3.5 w-3.5" />
                    已挂起 ({onHoldItems.length})
                  </button>

                  <button
                    type="button"
                    aria-pressed={isArchiveView}
                    title={isArchiveView ? '再次点击返回上一分组' : '查看已归档'}
                    onClick={() => {
                      if (isArchiveView) {
                        const prevCat: string = lastCategoryRef.current;
                        const prevVisible: boolean = visibleCategoryCounts.some(
                          (c: { name: string; count: number }) => c.name === prevCat,
                        );
                        const targetCat: string =
                          prevCat !== ARCHIVE_TAB && prevCat !== ON_HOLD_TAB && prevVisible
                            ? prevCat
                            : '全部';
                        setActiveCategory(targetCat);
                        setActiveSubTag('全部');
                        return;
                      }
                      if (activeCategory !== ARCHIVE_TAB && activeCategory !== ON_HOLD_TAB) {
                        lastCategoryRef.current = activeCategory;
                      }
                      setActiveCategory(ARCHIVE_TAB);
                      setActiveSubTag('全部');
                    }}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-medium tabular-nums transition ${
                      isArchiveView
                        ? 'border-[#E2E8F0] bg-white text-[#059669]'
                        : 'border-transparent bg-transparent text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]'
                    }`}
                  >
                    <Archive className="h-3.5 w-3.5" />
                    已归档 ({archivedItems.length})
                  </button>
                </div>
              </div>

              {/* Sub-tags & Quick Toggles */}
              <div className="mb-3.5 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto pb-1 sm:flex-wrap sm:pb-0">
                  {subTags.map((tag: string) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setActiveSubTag(tag)}
                      className={`shrink-0 cursor-pointer whitespace-nowrap rounded border px-2.5 py-0.5 text-xs transition ${
                        activeSubTag === tag
                          ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
                          : 'border-[#E2E8F0] bg-white text-[#64748B] hover:text-[#1E293B]'
                      }`}
                    >
                      {tag}
                    </button>
                  ))}
                </div>

                {isArchiveView ? (
                  <span className="shrink-0 whitespace-nowrap text-xs text-[#64748B] sm:pt-0.5">
                    取消勾选可恢复至原分组
                  </span>
                ) : isOnHoldView ? (
                  <span className="shrink-0 whitespace-nowrap text-xs text-[#B45309] sm:pt-0.5">
                    点击「恢复」可移回原分组继续跟进
                  </span>
                ) : (
                  <div className="flex shrink-0 flex-wrap items-center gap-3 text-xs text-[#64748B] sm:flex-nowrap sm:pt-0.5">
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={onlyUrgent}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setOnlyUrgent(e.target.checked)
                        }
                        className="h-3.5 w-3.5 accent-[#2563EB]"
                      />
                      仅看临近截止
                    </label>
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={onlyPromise}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setOnlyPromise(e.target.checked)
                        }
                        className="h-3.5 w-3.5 accent-[#2563EB]"
                      />
                      仅看个人承诺
                    </label>
                  </div>
                )}
              </div>

              {/* Todo Rows */}
              <div>
                {filteredItems.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[#E2E8F0] bg-white p-8 text-center text-xs text-[#64748B]">
                    {isArchiveView
                      ? '暂无已归档条目。'
                      : isOnHoldView
                        ? '暂无已挂起条目。'
                        : '当前分组下暂无未完成待办。'}
                  </div>
                ) : (
                  filteredItems.map((item: RadarItemDto) => {
                    const exitStage: ExitAnimStage | undefined = exitingStages[item.id];
                    const isCheckedAnim: boolean = exitStage === 'checked';
                    const isCollapsing: boolean = exitStage === 'collapsing';
                    const isExiting: boolean = Boolean(exitStage);
                    const isEntering: boolean = enteringIds.includes(item.id);
                    const isRestoredHighlight: boolean = restoredHighlightIds.includes(item.id);
                    const isZeroHeight: boolean = isCollapsing || isEntering;
                    const isMenuOpen: boolean = openMenuItemId === item.id;
                    const isStandupItem: boolean = item.section === 'standup';

                    return (
                      <div
                        key={item.id}
                        className={`grid transition-[grid-template-rows,margin,opacity] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                          isMenuOpen ? 'relative z-30' : ''
                        } ${
                          isZeroHeight
                            ? 'pointer-events-none mb-0 grid-rows-[0fr] opacity-0'
                            : 'mb-2 grid-rows-[1fr] opacity-100 last:mb-0'
                        }`}
                      >
                        <div className={`min-h-0 ${isMenuOpen ? 'overflow-visible' : 'overflow-hidden'}`}>
                          <div
                            className={`relative min-w-0 rounded-lg border px-3.5 py-3 transition-[transform,background-color,border-color,opacity] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                              isCheckedAnim || isCollapsing
                                ? 'border-[#BBF7D0] bg-[#F0FDF4]'
                                : isRestoredHighlight
                                  ? 'border-[#93C5FD] bg-[#EFF6FF]'
                                  : 'border-[#E2E8F0] bg-white hover:border-[#CBD5E1]'
                            } ${item.pinned ? 'border-l-[3px] border-l-[#2563EB]' : ''} ${
                              isCollapsing ? 'translate-x-5 scale-[0.985]' : 'translate-x-0 scale-100'
                            } ${isExiting ? 'pointer-events-none' : ''} ${
                              item.done && !isExiting ? 'opacity-75' : ''
                            }`}
                          >
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                              <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
                                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                  <input
                                    type="checkbox"
                                    checked={item.done || isExiting}
                                    onChange={() => void handleToggleDone(item)}
                                    className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[#2563EB]"
                                  />
                                  <span
                                    className={`mt-2 h-[7px] w-[7px] shrink-0 rounded-full ${priorityDotClass(
                                      item.priority,
                                    )}`}
                                  />
                                  <span
                                    onClick={() => void handleToggleDone(item)}
                                    className={`min-w-0 flex-1 cursor-pointer whitespace-pre-line text-sm font-medium leading-relaxed break-words [overflow-wrap:anywhere] transition-colors duration-200 ${
                                      item.done || isExiting
                                        ? 'text-[#64748B] line-through'
                                        : 'text-[#1E293B]'
                                    }`}
                                  >
                                    {renderRichText(item.title, { toLingxiUrl, shouldOpenBlank })}
                                  </span>
                                </div>
                            <div className="mt-0.5 flex shrink-0 items-center gap-2 sm:hidden">
                              {!item.done ? (
                                <button
                                  type="button"
                                  title={item.pinned ? '取消置顶' : '置顶'}
                                  onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                    e.stopPropagation();
                                    void handleTogglePinItem(item);
                                  }}
                                  className={`cursor-pointer p-0.5 transition ${
                                    item.pinned
                                      ? 'text-[#2563EB]'
                                      : 'text-[#94A3B8] hover:text-[#2563EB]'
                                  }`}
                                >
                                  <Pin
                                    className={`h-3.5 w-3.5 ${item.pinned ? 'fill-[#2563EB]' : ''}`}
                                  />
                                </button>
                              ) : null}
                              {!item.done ? (
                                <button
                                  type="button"
                                  onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                    e.stopPropagation();
                                    void handleToggleHold(item);
                                  }}
                                  className="cursor-pointer text-xs text-[#B45309] hover:underline"
                                >
                                  {item.onHold ? '恢复' : '挂起'}
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                  e.stopPropagation();
                                  setEditingItem(item);
                                }}
                                className="cursor-pointer text-xs text-[#64748B] hover:text-[#2563EB]"
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                  e.stopPropagation();
                                  void handleDeleteItem(item);
                                }}
                                className="cursor-pointer text-xs text-[#94A3B8] hover:text-[#DC2626]"
                              >
                                删除
                              </button>
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6 sm:pl-0">
                            {item.isSelfPromise ? (
                              <span className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 text-[11px] font-medium text-[#2563EB]">
                                个人承诺
                              </span>
                            ) : null}

                            {/* Per-item Category Selector Dropdown (or Standup Badge) */}
                            {isStandupItem ? (
                              <span className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 text-[11px] font-medium text-[#2563EB]">
                                早会 · {item.category}
                              </span>
                            ) : (
                              <div
                                className="relative"
                                ref={isMenuOpen ? menuContainerRef : undefined}
                              >
                                <button
                                  type="button"
                                  onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                    e.stopPropagation();
                                    setOpenMenuItemId(isMenuOpen ? null : item.id);
                                    setMenuCreatingCat(false);
                                    setMenuNewCatName('');
                                  }}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[11px] font-medium text-[#1E293B] transition hover:border-[#2563EB] hover:text-[#2563EB]"
                                >
                                  <span>{item.category || '日常协作'}</span>
                                  <ChevronDown className="h-3 w-3 text-[#64748B]" />
                                </button>

                                {isMenuOpen ? (
                                  <div className="absolute left-0 top-full z-40 mt-1 w-48 rounded-lg border border-[#E2E8F0] bg-white py-1 shadow-lg sm:left-auto sm:right-0">
                                    <div className="max-h-52 overflow-y-auto">
                                      {categories.map((cat: string) => {
                                        const selected: boolean = item.category === cat;
                                        return (
                                          <button
                                            key={cat}
                                            type="button"
                                            onClick={() => void handleChangeItemCategory(item, cat)}
                                            className={`flex w-full cursor-pointer items-center justify-between px-3 py-1.5 text-left text-xs transition hover:bg-[#F1F5F9] ${
                                              selected
                                                ? 'font-semibold text-[#2563EB]'
                                                : 'text-[#1E293B]'
                                            }`}
                                          >
                                            <span className="truncate">{cat}</span>
                                            {selected ? <Check className="h-3.5 w-3.5" /> : null}
                                          </button>
                                        );
                                      })}
                                    </div>
                                    <div className="my-1 border-t border-[#E2E8F0]" />
                                    {menuCreatingCat ? (
                                      <div className="flex items-center gap-1 px-2 py-1">
                                        <input
                                          type="text"
                                          autoFocus
                                          value={menuNewCatName}
                                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                            setMenuNewCatName(e.target.value)
                                          }
                                          onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                                            if (e.key === 'Enter') {
                                              void handleMenuCreateAndMove(item);
                                            }
                                            if (e.key === 'Escape') {
                                              setMenuCreatingCat(false);
                                            }
                                          }}
                                          placeholder="新分组名称"
                                          className="h-7 min-w-0 flex-1 rounded border border-[#E2E8F0] px-2 text-xs outline-none focus:border-[#2563EB]"
                                        />
                                        <button
                                          type="button"
                                          onClick={() => void handleMenuCreateAndMove(item)}
                                          className="h-7 shrink-0 cursor-pointer rounded bg-[#2563EB] px-2 text-xs font-medium text-white"
                                        >
                                          确定
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setMenuCreatingCat(true)}
                                        className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-1.5 text-left text-xs font-medium text-[#2563EB] transition hover:bg-[#EFF6FF]"
                                      >
                                        <Plus className="h-3.5 w-3.5" />
                                        <span>新建分组</span>
                                      </button>
                                    )}
                                  </div>
                                ) : null}
                              </div>
                            )}

                            <span className="rounded border border-[#E2E8F0] bg-[#F1F5F9] px-2 py-0.5 text-[11px] font-medium text-[#64748B]">
                              {item.subTag || '常规'}
                            </span>
                            {!isStandupItem && item.topicId && topicNameById.get(item.topicId) ? (
                              <button
                                type="button"
                                onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                  e.stopPropagation();
                                  setSelectedTopicId(item.topicId || '');
                                  setActiveMainTab('topics');
                                }}
                                title="前往事项进度查看详情"
                                className="cursor-pointer rounded border border-[#C7D2FE] bg-[#EEF2FF] px-2 py-0.5 text-[11px] font-medium text-[#4338CA] transition hover:bg-[#E0E7FF]"
                              >
                                {topicNameById.get(item.topicId)}
                              </button>
                            ) : null}
                            <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-xs text-[#64748B] tabular-nums">
                              截止：{item.dueDate || '待定'}
                            </span>
                            {!item.done ? (
                              <button
                                type="button"
                                title={item.pinned ? '取消置顶' : '置顶'}
                                onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                  e.stopPropagation();
                                  void handleTogglePinItem(item);
                                }}
                                className={`hidden cursor-pointer p-0.5 transition sm:inline-flex ${
                                  item.pinned
                                    ? 'text-[#2563EB]'
                                    : 'text-[#94A3B8] hover:text-[#2563EB]'
                                }`}
                              >
                                <Pin
                                  className={`h-3.5 w-3.5 ${item.pinned ? 'fill-[#2563EB]' : ''}`}
                                />
                              </button>
                            ) : null}
                            {!item.done ? (
                              <button
                                type="button"
                                onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                  e.stopPropagation();
                                  void handleToggleHold(item);
                                }}
                                title={item.onHold ? '恢复至原分组' : '暂时挂起（不归档，稍后处理）'}
                                className="ml-1 hidden cursor-pointer text-xs text-[#B45309] hover:underline sm:inline"
                              >
                                {item.onHold ? '恢复' : '挂起'}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                e.stopPropagation();
                                setEditingItem(item);
                              }}
                              className="ml-1 hidden cursor-pointer text-xs text-[#64748B] hover:text-[#2563EB] sm:inline"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteItem(item)}
                              className="ml-1 hidden cursor-pointer text-xs text-[#94A3B8] hover:text-[#DC2626] sm:inline"
                            >
                              删除
                            </button>
                          </div>
                        </div>

                        {!isStandupItem ? (
                          <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 pl-6 text-xs text-[#64748B] sm:grid-cols-3">
                            <div className="min-w-0 whitespace-pre-line leading-relaxed break-words [overflow-wrap:anywhere]">
                              <span className="font-medium text-[#1E293B]">需准备：</span>
                              {item.prepare
                                ? renderRichText(item.prepare, { toLingxiUrl, shouldOpenBlank })
                                : '暂无'}
                            </div>
                            <div className="min-w-0 whitespace-pre-line leading-relaxed break-words [overflow-wrap:anywhere]">
                              <span className="font-medium text-[#1E293B]">需沟通：</span>
                              {item.askWho
                                ? renderRichText(item.askWho, { toLingxiUrl, shouldOpenBlank })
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
                                      shouldOpenBlank(item.sourceUrl)
                                        ? 'noopener noreferrer'
                                        : undefined
                                    }
                                    className="text-[#2563EB] hover:underline"
                                  >
                                    {item.sourceLabel || '查看原文'}
                                  </a>
                                ) : (
                                  <span>{item.sourceLabel || '飞书消息'}</span>
                                )}
                              </span>
                              {item.sourceContext ? (
                                <button
                                  type="button"
                                  onClick={() => toggleContext(item.id)}
                                  className="cursor-pointer rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                                >
                                  {expandedContextIds.includes(item.id) ? '收起原文' : '看原文'}
                                </button>
                              ) : null}
                              {item.sourceImages.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => openImageLightbox(item.sourceImages, 0)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#2563EB] hover:bg-[#DBEAFE]"
                                >
                                  <ImageIcon className="h-3 w-3" />
                                  <span>
                                    {item.sourceImages.length > 1
                                      ? `图片 (${item.sourceImages.length})`
                                      : '图片'}
                                  </span>
                                </button>
                              ) : null}
                            </div>
                          </div>
                        ) : null}
                        {renderContextBox(item)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </>
        )}
      </div>

      <UndoBanner banner={undoBanner} onDismiss={dismissBanner} />
      {editingItem ? (
        <EditRadarItemModal
          item={editingItem}
          categories={categories}
          topics={topics}
          onClose={() => setEditingItem(null)}
          onSave={handleEditItem}
        />
      ) : null}
      {createTodoDefaults ? (
        <EditRadarItemModal
          createDefaults={createTodoDefaults}
          categories={categories}
          topics={topics}
          onClose={() => setCreateTodoDefaults(null)}
          onCreate={handleCreateTodo}
        />
      ) : null}
      {showSuggestModal ? (
        <TopicSuggestModal
          suggestedTopics={suggestedTopics}
          formalTopics={formalTopics}
          todos={todoItems}
          categories={categories}
          onClose={() => setShowSuggestModal(false)}
          onConfirmTopic={handleConfirmSuggestedTopic}
          onMergeTopic={handleMergeSuggestedTopic}
          onDeleteTopic={handleDeleteSuggestedTopic}
        />
      ) : null}
      {lightboxState ? (
        <ImageLightboxModal
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
        />
      ) : null}
      {showLlmModal ? <LlmSettingsModal onClose={() => setShowLlmModal(false)} /> : null}
      <AiWorkbenchDrawer
        open={showAiWorkbench}
        onClose={() => setShowAiWorkbench(false)}
        onBoardRefresh={refreshBoardSilently}
        onTriggerFeishuSync={handleTriggerFeishuSync}
        syncStatus={syncStatus}
        isRemoteSyncActive={isRemoteSyncActive}
        onOpenLlmSettings={() => {
          if (typeof window !== 'undefined' && window.innerWidth < 1024) {
            setShowAiWorkbench(false);
          }
          setShowLlmModal(true);
        }}
      />
    </div>
  );
}
