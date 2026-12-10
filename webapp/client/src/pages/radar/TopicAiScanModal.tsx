import React, { useEffect, useMemo, useRef, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import {
  AlertCircle,
  Check,
  Clock,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  RadarPriority,
  TopicContact,
  TopicDto,
  TopicScanJobDto,
  TopicScanMatchedTodo,
  TopicScanNewTodo,
  TopicScanPreviewDto,
  TopicScanProposedLog,
  TopicStatus,
} from '@shared/api.interface';
import { radarApi } from '@/api';
import TopicContactsEditor, { mergePendingContact } from './TopicContactsEditor';
import { renderRichText } from './textUtils';

export interface TopicAiScanDraft {
  topicId?: string | null;
  name: string;
  category: string;
  parentId?: string | null;
  parentName?: string;
  scanPrompt?: string;
  autoStart?: boolean;
}

interface TopicAiScanModalProps {
  draft: TopicAiScanDraft;
  categories: string[];
  topLevelTopics: TopicDto[];
  existingTopic?: TopicDto | null;
  onClose: () => void;
  onApplied: (topicId: string) => Promise<void>;
  toLingxiUrl: (url: string) => string;
  shouldOpenBlank: (rawUrl: string) => boolean;
}

interface EditableProposedLog extends TopicScanProposedLog {
  selected: boolean;
}

interface EditableMatchedTodo extends TopicScanMatchedTodo {
  selected: boolean;
}

interface EditableNewTodo extends TopicScanNewTodo {
  selected: boolean;
}

function getTodayCnDate(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

export default function TopicAiScanModal({
  draft,
  categories,
  topLevelTopics,
  existingTopic,
  onClose,
  onApplied,
  toLingxiUrl,
  shouldOpenBlank,
}: TopicAiScanModalProps) {
  const isNewMode: boolean = !draft.topicId;

  // Query parameters
  const [name, setName] = useState<string>(draft.name);
  const [category, setCategory] = useState<string>(draft.category || categories[0] || '版本迭代');
  const [parentId, setParentId] = useState<string>(draft.parentId || '');
  const [scanPrompt, setScanPrompt] = useState<string>(draft.scanPrompt || '');
  const [lookbackDays, setLookbackDays] = useState<number>(14);

  // Scan execution state
  const [job, setJob] = useState<TopicScanJobDto | null>(null);
  const [scanning, setScanning] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string>('');
  const [pendingTooLong, setPendingTooLong] = useState<boolean>(false);
  const [rerollCount, setRerollCount] = useState<number>(0);
  const [applying, setApplying] = useState<boolean>(false);
  const activeReqIdRef = useRef<string>('');
  const pendingStartAtRef = useRef<number>(0);

  // Preview editable state
  const [cacheKey, setCacheKey] = useState<string>('');
  const [applyMeta, setApplyMeta] = useState<boolean>(true);
  const [editStatus, setEditStatus] = useState<'active' | 'blocked' | 'on_hold' | 'done'>(
    existingTopic &&
      (existingTopic.status === 'blocked' ||
        existingTopic.status === 'on_hold' ||
        existingTopic.status === 'done')
      ? existingTopic.status
      : 'active',
  );
  const [editSummary, setEditSummary] = useState<string>(existingTopic?.summary ?? '');
  const [editLeadOwner, setEditLeadOwner] = useState<string>(existingTopic?.leadOwner ?? '');
  const [editContacts, setEditContacts] = useState<TopicContact[]>(existingTopic?.contacts ?? []);
  const pendingContactRef = useRef<TopicContact | null>(null);

  const [logs, setLogs] = useState<EditableProposedLog[]>([]);
  const [matchedTodos, setMatchedTodos] = useState<EditableMatchedTodo[]>([]);
  const [newTodos, setNewTodos] = useState<EditableNewTodo[]>([]);
  const [expandedCtxIds, setExpandedCtxIds] = useState<Record<string, boolean>>({});

  const parentTopicName: string = useMemo(() => {
    if (!parentId) return draft.parentName || '';
    return topLevelTopics.find((t: TopicDto) => t.id === parentId)?.name ?? draft.parentName ?? '';
  }, [parentId, topLevelTopics, draft.parentName]);

  const populatePreview = (preview: TopicScanPreviewDto) => {
    setCacheKey(preview.cacheKey || '');
    if (isNewMode) {
      setApplyMeta(true);
      setEditStatus(preview.suggestedStatus || 'active');
      setEditSummary(preview.suggestedSummary || '');
      setEditLeadOwner(preview.suggestedLeadOwner || '');
      setEditContacts(preview.suggestedContacts || []);
    } else {
      const hasMetaDelta = Boolean(
        preview.suggestedSummary ||
          preview.suggestedLeadOwner ||
          preview.suggestedContacts.length > 0,
      );
      setApplyMeta(hasMetaDelta);
      setEditStatus(
        preview.suggestedStatus ||
          (existingTopic?.status === 'blocked' ||
          existingTopic?.status === 'on_hold' ||
          existingTopic?.status === 'done'
            ? existingTopic.status
            : 'active'),
      );
      setEditSummary(preview.suggestedSummary || existingTopic?.summary || '');
      setEditLeadOwner(preview.suggestedLeadOwner || existingTopic?.leadOwner || '');
      setEditContacts(
        preview.suggestedContacts.length > 0
          ? preview.suggestedContacts
          : (existingTopic?.contacts ?? []),
      );
    }

    setLogs(
      preview.proposedLogs.map((lg: TopicScanProposedLog) => ({
        ...lg,
        selected: true,
      })),
    );
    setMatchedTodos(
      preview.matchedTodos.map((mt: TopicScanMatchedTodo) => ({
        ...mt,
        selected:
          !mt.currentTopicId ||
          mt.currentTopicId === draft.topicId ||
          (Boolean(parentId) && mt.currentTopicId === parentId),
      })),
    );
    setNewTodos(
      preview.newTodos.map((nt: TopicScanNewTodo) => ({
        ...nt,
        selected: true,
      })),
    );
  };

  const triggerFullScan = async (options?: { reuseCache?: boolean; nextReroll?: number }) => {
    const cleanName = name.trim();
    if (!cleanName) {
      setScanError('请先填写事项标题');
      return;
    }
    const useCache = Boolean(options?.reuseCache && cacheKey);
    const nextRoll = options?.nextReroll ?? (useCache ? rerollCount + 1 : 0);
    setRerollCount(nextRoll);
    setScanError('');
    setPendingTooLong(false);
    setScanning(true);

    try {
      const started = await radarApi.startTopicScan({
        topicId: draft.topicId || null,
        name: cleanName,
        category,
        parentId: parentId || null,
        parentName: parentTopicName,
        scanPrompt: scanPrompt.trim(),
        lookbackDays,
        reuseCacheKey: useCache ? cacheKey : '',
        rerollCount: nextRoll,
      });
      activeReqIdRef.current = started.requestId;
      pendingStartAtRef.current = Date.now();
      setJob(started);
    } catch (err) {
      logger.error('发起 AI 扫描失败', err);
      setScanning(false);
      setScanError('发起扫描失败，请重试或使用仅扫描看板待办模式');
    }
  };

  const triggerTodosOnlyScan = async (nextRoll = rerollCount) => {
    const cleanName = name.trim();
    if (!cleanName) {
      setScanError('请先填写事项标题');
      return;
    }
    setScanError('');
    setPendingTooLong(false);
    setScanning(true);
    try {
      const doneJob = await radarApi.scanTopicTodosOnly({
        topicId: draft.topicId || null,
        name: cleanName,
        category,
        parentId: parentId || null,
        parentName: parentTopicName,
        scanPrompt: scanPrompt.trim(),
        lookbackDays,
        rerollCount: nextRoll,
      });
      activeReqIdRef.current = doneJob.requestId;
      setJob(doneJob);
      setScanning(false);
      if (doneJob.result) {
        populatePreview(doneJob.result);
      }
    } catch (err) {
      logger.error('云端待办扫描失败', err);
      setScanning(false);
      setScanError('云端待办扫描失败，请重试');
    }
  };

  // Auto-start when opened from "AI 扫描并预览"
  const autoStartedRef = useRef<boolean>(false);
  useEffect(() => {
    if (draft.autoStart && !autoStartedRef.current && draft.name.trim()) {
      autoStartedRef.current = true;
      void triggerFullScan({ reuseCache: false, nextReroll: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll job status while pending/running
  useEffect(() => {
    if (!scanning || !job || job.mode !== 'full') return;
    if (job.status !== 'pending' && job.status !== 'running') return;

    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const latest = await radarApi.fetchTopicScanStatus();
          if (activeReqIdRef.current && latest.requestId !== activeReqIdRef.current) {
            return;
          }
          setJob(latest);
          if (
            latest.status === 'pending' &&
            pendingStartAtRef.current > 0 &&
            Date.now() - pendingStartAtRef.current > 12000
          ) {
            setPendingTooLong(true);
          }
          if (latest.status === 'done') {
            setScanning(false);
            setPendingTooLong(false);
            if (latest.result) {
              populatePreview(latest.result);
            }
          } else if (latest.status === 'error' || latest.status === 'idle') {
            setScanning(false);
            setPendingTooLong(false);
            if (latest.status === 'error') {
              setScanError(latest.message || '电脑端扫描失败');
            }
          }
        } catch (err) {
          logger.warn('轮询扫描状态波动', err);
        }
      })();
    }, 1800);

    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning, job?.requestId, job?.status, job?.mode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !applying) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, applying]);

  const handleApply = async () => {
    const cleanName = name.trim();
    if (!cleanName || applying) return;
    setApplying(true);
    setScanError('');
    try {
      const finalContacts = mergePendingContact(editContacts, pendingContactRef.current);
      const selectedLogs = logs
        .filter((lg: EditableProposedLog) => lg.selected && lg.content.trim().length > 0)
        .map((lg: EditableProposedLog) => ({
          logDate: lg.logDate || getTodayCnDate(),
          content: lg.content.trim(),
          sourceLabel: lg.sourceLabel || 'AI定向扫描',
          sourceUrl: lg.sourceUrl || '',
          sourceContext: lg.sourceContext || '',
        }));
      const selectedLinkTodoIds = matchedTodos
        .filter((mt: EditableMatchedTodo) => mt.selected)
        .map((mt: EditableMatchedTodo) => mt.todoId);
      const selectedNewTodos = newTodos
        .filter((nt: EditableNewTodo) => nt.selected && nt.title.trim().length > 0)
        .map((nt: EditableNewTodo) => ({
          title: nt.title.trim(),
          category: nt.category || category,
          subTag: nt.subTag || cleanName.slice(0, 24),
          priority: nt.priority,
          dueDate: nt.dueDate || '待定',
          prepare: nt.prepare || '',
          askWho: nt.askWho || '',
          sourceLabel: nt.sourceLabel || 'AI事项扫描',
          sourceUrl: nt.sourceUrl || '',
          sourceContext: nt.sourceContext || '',
        }));

      const res = await radarApi.applyTopicScan({
        topicId: draft.topicId || null,
        name: cleanName,
        category,
        parentId: isNewMode ? parentId || null : undefined,
        applyMeta,
        status: editStatus as TopicStatus,
        summary: editSummary.trim(),
        leadOwner: editLeadOwner.trim(),
        contacts: finalContacts,
        logs: selectedLogs,
        linkTodoIds: selectedLinkTodoIds,
        newTodos: selectedNewTodos,
      });
      await onApplied(res.topic.id);
      onClose();
    } catch (err) {
      logger.error('应用 AI 扫描结果失败', err);
      setScanError('保存应用失败，请检查表单内容并重试');
    } finally {
      setApplying(false);
    }
  };

  const toggleCtx = (id: string) => {
    setExpandedCtxIds((prev: Record<string, boolean>) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectedLogsCount = logs.filter((x) => x.selected && x.content.trim()).length;
  const selectedMatchedCount = matchedTodos.filter((x) => x.selected).length;
  const selectedNewTodosCount = newTodos.filter((x) => x.selected && x.title.trim()).length;
  const hasPreview = Boolean(job?.result);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="事项 AI 自动扫描与关联预览"
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
    >
      <button
        type="button"
        aria-label="关闭弹窗"
        onClick={() => {
          if (!applying) onClose();
        }}
        className="fixed inset-0 bg-[#0F172A]/45"
      />

      <div className="relative z-10 flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-xl border border-[#E2E8F0] bg-white shadow-xl sm:max-w-3xl sm:rounded-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#2563EB]" />
            <div>
              <h2 className="text-sm font-semibold text-[#1E293B]">
                {isNewMode ? '新建事项 · AI 扫描飞书与待办预览' : 'AI 扫描飞书与待办关联'}
              </h2>
              <p className="mt-0.5 text-[11px] text-[#64748B]">
                支持先预览、勾选编辑与换一版提炼（重 Roll），满意后再写入看板。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!applying) onClose();
            }}
            className="cursor-pointer rounded-md p-1 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {/* Scan Criteria Bar */}
          <div className="space-y-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <div className={isNewMode ? 'sm:col-span-5' : 'sm:col-span-6'}>
                <label className="mb-1 block font-medium text-[#475569]">事项标题</label>
                <input
                  type="text"
                  maxLength={120}
                  value={name}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
                  placeholder="输入要追踪的事项或需求名称"
                  className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs font-medium text-[#1E293B] outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className={isNewMode ? 'sm:col-span-3' : 'sm:col-span-4'}>
                <label className="mb-1 block font-medium text-[#475569]">归属分类</label>
                <select
                  value={category}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setCategory(e.target.value)}
                  className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                >
                  {categories.map((c: string) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              {isNewMode ? (
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-[#475569]">父事项</label>
                  <select
                    value={parentId}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setParentId(e.target.value)}
                    className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                  >
                    <option value="">独立事项</option>
                    {topLevelTopics.map((pt: TopicDto) => (
                      <option key={pt.id} value={pt.id}>
                        {pt.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[#475569]">回溯范围</label>
                <select
                  value={lookbackDays}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                    setLookbackDays(Number(e.target.value) || 14)
                  }
                  className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                >
                  <option value={7}>近 7 天</option>
                  <option value={14}>近 14 天</option>
                  <option value={30}>近 30 天</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#475569]">
                扫描要求（选填，修改后可点重 Roll 立刻按新要求重整）
              </label>
              <input
                type="text"
                maxLength={500}
                value={scanPrompt}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setScanPrompt(e.target.value)}
                placeholder="例如：重点关注和前后端对齐的排期、接口卡点与审核进展，排除打包广播"
                className="h-8 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-2">
                {cacheKey ? (
                  <button
                    type="button"
                    disabled={scanning || !name.trim()}
                    onClick={() => void triggerFullScan({ reuseCache: true })}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-[#2563EB] px-3 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                    <span>换一版提炼（快 Roll{rerollCount > 0 ? ` #${rerollCount + 1}` : ''}）</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  disabled={scanning || !name.trim()}
                  onClick={() => void triggerFullScan({ reuseCache: false, nextReroll: 0 })}
                  className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50 ${
                    cacheKey
                      ? 'border border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F1F5F9]'
                      : 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
                  }`}
                >
                  <Search className="h-3.5 w-3.5" />
                  <span>{cacheKey ? '重新扫描飞书' : '扫描飞书与待办'}</span>
                </button>

                <button
                  type="button"
                  disabled={scanning || !name.trim()}
                  onClick={() => void triggerTodosOnlyScan(hasPreview ? rerollCount + 1 : 0)}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[#CBD5E1] bg-white px-3 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9] disabled:opacity-50"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>仅云端匹配待办</span>
                </button>
              </div>

              {job?.result ? (
                <div className="text-[11px] text-[#64748B] tabular-nums">
                  引擎：{job.result.engine || 'rule'} · 飞书 {job.result.feishuScannedCount} 条 · 待办{' '}
                  {job.result.todosScannedCount} 项
                </div>
              ) : null}
            </div>
          </div>

          {/* Scanning Progress / Alerts */}
          {scanning ? (
            <div className="space-y-2 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3.5 py-3 text-xs text-[#1E40AF]">
              <div className="flex items-center gap-2 font-medium">
                <Loader2 className="h-4 w-4 animate-spin text-[#2563EB]" />
                <span>{job?.message || '正在扫描飞书消息与看板待办...'}</span>
              </div>
              {pendingTooLong ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-2 text-[11px] text-[#92400E]">
                  <span className="flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                    电脑端监听服务暂未认领（可能电脑休眠或飞书代理受阻），可先用云端待办即时匹配。
                  </span>
                  <button
                    type="button"
                    onClick={() => void triggerTodosOnlyScan(0)}
                    className="cursor-pointer rounded bg-[#D97706] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B45309]"
                  >
                    立即匹配云端待办
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {scanError ? (
            <div className="flex items-center gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#DC2626]">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{scanError}</span>
            </div>
          ) : null}

          {job?.result?.warnings && job.result.warnings.length > 0 ? (
            <div className="space-y-1 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2 text-[11px] text-[#92400E]">
              {job.result.warnings.map((w: string, i: number) => (
                <div key={`warn-${i}`}>提示：{w}</div>
              ))}
            </div>
          ) : null}

          {!hasPreview && !scanning ? (
            <div className="rounded-lg border border-dashed border-[#CBD5E1] px-6 py-10 text-center text-xs text-[#64748B]">
              确认上方标题和扫描要求后，点击「扫描飞书与待办」或「仅云端匹配待办」，结果将在这里展示供你预览、修改与勾选。
            </div>
          ) : null}

          {/* Preview Results */}
          {hasPreview ? (
            <div className="space-y-4">
              {/* 1. Meta suggestion */}
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-3.5">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <label className="flex cursor-pointer items-center gap-2 font-semibold text-[#1E293B]">
                    <input
                      type="checkbox"
                      checked={applyMeta}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setApplyMeta(e.target.checked)
                      }
                      className="h-3.5 w-3.5 accent-[#2563EB]"
                    />
                    <span>{isNewMode ? '基本信息与人员' : '更新事项摘要与人员信息'}</span>
                  </label>
                  <select
                    value={editStatus}
                    disabled={!applyMeta}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      setEditStatus(
                        e.target.value as 'active' | 'blocked' | 'on_hold' | 'done',
                      )
                    }
                    className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] disabled:opacity-50"
                  >
                    <option value="active">推进中</option>
                    <option value="blocked">有卡点</option>
                    <option value="on_hold">已挂起</option>
                    <option value="done">已完结</option>
                  </select>
                </div>

                {applyMeta ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                      <div className="sm:col-span-4">
                        <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                          负责人
                        </label>
                        <input
                          type="text"
                          value={editLeadOwner}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setEditLeadOwner(e.target.value)
                          }
                          placeholder="如 张三 / 李四"
                          className="h-8 w-full rounded border border-[#CBD5E1] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                        />
                      </div>
                      <div className="sm:col-span-8">
                        <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                          阶段摘要
                        </label>
                        <input
                          type="text"
                          value={editSummary}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                            setEditSummary(e.target.value)
                          }
                          placeholder="一句话概括当前阶段与核心结论"
                          className="h-8 w-full rounded border border-[#CBD5E1] px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#475569]">
                        涉及沟通人
                      </label>
                      <TopicContactsEditor
                        contacts={editContacts}
                        onChange={setEditContacts}
                        pendingRef={pendingContactRef}
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {/* 2. Proposed Progress Logs */}
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-3.5">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#1E293B]">
                    飞书进展时间线（已选 {selectedLogsCount} / {logs.length}）
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() =>
                        setLogs((prev) => [
                          ...prev,
                          {
                            id: `plog_manual_${Date.now()}`,
                            logDate: getTodayCnDate(),
                            content: '',
                            sourceLabel: '手动补充',
                            sourceUrl: '',
                            sourceContext: '',
                            selected: true,
                          },
                        ])
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#CBD5E1] bg-white px-2 py-0.5 text-[#334155] hover:bg-[#F1F5F9]"
                    >
                      <Plus className="h-3 w-3" />
                      补一条
                    </button>
                    {logs.length > 0 ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setLogs((prev) => prev.map((x) => ({ ...x, selected: true })))
                          }
                          className="cursor-pointer text-[#2563EB] hover:underline"
                        >
                          全选
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setLogs((prev) => prev.map((x) => ({ ...x, selected: false })))
                          }
                          className="cursor-pointer text-[#64748B] hover:underline"
                        >
                          全不选
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>

                {logs.length === 0 ? (
                  <div className="rounded border border-dashed border-[#CBD5E1] px-3 py-3 text-center text-[11px] text-[#64748B]">
                    本次未提取到新的飞书进展记录，可点击「补一条」手动补充或调整关键词后重试。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {logs.map((lg: EditableProposedLog) => {
                      const ctxOpen = Boolean(expandedCtxIds[lg.id]);
                      const url = toLingxiUrl(lg.sourceUrl);
                      return (
                        <div
                          key={lg.id}
                          className={`rounded-md border p-2.5 ${
                            lg.selected
                              ? 'border-[#CBD5E1] bg-[#F8FAFC]'
                              : 'border-[#E2E8F0] bg-white opacity-60'
                          }`}
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={lg.selected}
                              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                setLogs((prev) =>
                                  prev.map((x) =>
                                    x.id === lg.id ? { ...x, selected: e.target.checked } : x,
                                  ),
                                )
                              }
                              className="mt-1.5 h-3.5 w-3.5 shrink-0 accent-[#2563EB]"
                            />
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <input
                                  type="date"
                                  value={lg.logDate}
                                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                    setLogs((prev) =>
                                      prev.map((x) =>
                                        x.id === lg.id ? { ...x, logDate: e.target.value } : x,
                                      ),
                                    )
                                  }
                                  className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-[11px] text-[#1E293B]"
                                />
                                <div className="flex items-center gap-2 text-[11px] text-[#64748B]">
                                  {lg.sourceLabel ? <span>来源：{lg.sourceLabel}</span> : null}
                                  {lg.sourceContext ? (
                                    <button
                                      type="button"
                                      onClick={() => toggleCtx(lg.id)}
                                      className="cursor-pointer text-[#2563EB] hover:underline"
                                    >
                                      {ctxOpen ? '收起原文' : '看原文'}
                                    </button>
                                  ) : null}
                                  {url ? (
                                    <a
                                      href={url}
                                      target={shouldOpenBlank(lg.sourceUrl) ? '_blank' : '_self'}
                                      rel="noopener noreferrer"
                                      className="text-[#2563EB] hover:underline"
                                    >
                                      打开会话
                                    </a>
                                  ) : null}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLogs((prev) => prev.filter((x) => x.id !== lg.id))
                                    }
                                    className="cursor-pointer text-[#94A3B8] hover:text-[#DC2626]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                              <textarea
                                rows={2}
                                value={lg.content}
                                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                                  setLogs((prev) =>
                                    prev.map((x) =>
                                      x.id === lg.id ? { ...x, content: e.target.value } : x,
                                    ),
                                  )
                                }
                                placeholder="填写该日期的具体进展或结论"
                                className="w-full rounded border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                              />
                              {ctxOpen && lg.sourceContext ? (
                                <div className="whitespace-pre-wrap rounded border border-[#E2E8F0] bg-white px-2.5 py-2 text-[11px] text-[#475569] break-words [overflow-wrap:anywhere]">
                                  {renderRichText(lg.sourceContext, { toLingxiUrl, shouldOpenBlank })}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 3. Matched Existing Todos */}
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-3.5">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#1E293B]">
                    关联已有待办（已选 {selectedMatchedCount} / {matchedTodos.length}）
                  </div>
                  {matchedTodos.length > 0 ? (
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          setMatchedTodos((prev) => prev.map((x) => ({ ...x, selected: true })))
                        }
                        className="cursor-pointer text-[#2563EB] hover:underline"
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMatchedTodos((prev) => prev.map((x) => ({ ...x, selected: false })))
                        }
                        className="cursor-pointer text-[#64748B] hover:underline"
                      >
                        全不选
                      </button>
                    </div>
                  ) : null}
                </div>

                {matchedTodos.length === 0 ? (
                  <div className="rounded border border-dashed border-[#CBD5E1] px-3 py-3 text-center text-[11px] text-[#64748B]">
                    看板现有待办中暂未匹配到相关项。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {matchedTodos.map((mt: EditableMatchedTodo) => {
                      const inParentTopic = Boolean(parentId) && mt.currentTopicId === parentId;
                      const inOtherTopic =
                        Boolean(mt.currentTopicId) &&
                        mt.currentTopicId !== draft.topicId &&
                        !inParentTopic;
                      return (
                        <label
                          key={mt.todoId}
                          className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 transition ${
                            mt.selected
                              ? 'border-[#BFDBFE] bg-[#EFF6FF]/40'
                              : 'border-[#E2E8F0] bg-white opacity-70'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={mt.selected}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                              setMatchedTodos((prev) =>
                                prev.map((x) =>
                                  x.todoId === mt.todoId
                                    ? { ...x, selected: e.target.checked }
                                    : x,
                                ),
                              )
                            }
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#2563EB]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-[#1E293B]">{mt.title}</span>
                              <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#64748B]">
                                {mt.category}
                              </span>
                              {mt.dueDate && mt.dueDate !== '待定' ? (
                                <span className="text-[10px] text-[#64748B] tabular-nums">
                                  截止 {mt.dueDate}
                                </span>
                              ) : null}
                              {inParentTopic ? (
                                <span className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] text-[#2563EB]">
                                  原属父事项：{mt.currentTopicName || parentTopicName}（勾选后细化移入）
                                </span>
                              ) : null}
                              {inOtherTopic ? (
                                <span className="rounded border border-[#FDE68A] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] text-[#B45309]">
                                  原属：{mt.currentTopicName || '其他事项'}（勾选后移入）
                                </span>
                              ) : null}
                            </div>
                            {mt.reason ? (
                              <div className="mt-0.5 text-[11px] text-[#64748B]">
                                推荐理由：{mt.reason}
                              </div>
                            ) : null}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 4. New Todos Discovered from Feishu */}
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-3.5">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#1E293B]">
                    飞书新发现待办建议（已选 {selectedNewTodosCount} / {newTodos.length}）
                  </div>
                  {newTodos.length > 0 ? (
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          setNewTodos((prev) => prev.map((x) => ({ ...x, selected: true })))
                        }
                        className="cursor-pointer text-[#2563EB] hover:underline"
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setNewTodos((prev) => prev.map((x) => ({ ...x, selected: false })))
                        }
                        className="cursor-pointer text-[#64748B] hover:underline"
                      >
                        全不选
                      </button>
                    </div>
                  ) : null}
                </div>

                {newTodos.length === 0 ? (
                  <div className="rounded border border-dashed border-[#CBD5E1] px-3 py-3 text-center text-[11px] text-[#64748B]">
                    本次飞书扫描暂未发现漏记的新待办。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {newTodos.map((nt: EditableNewTodo) => {
                      const ctxOpen = Boolean(expandedCtxIds[nt.id]);
                      const url = toLingxiUrl(nt.sourceUrl);
                      return (
                        <div
                          key={nt.id}
                          className={`rounded-md border p-2.5 ${
                            nt.selected
                              ? 'border-[#CBD5E1] bg-[#F8FAFC]'
                              : 'border-[#E2E8F0] bg-white opacity-60'
                          }`}
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={nt.selected}
                              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                setNewTodos((prev) =>
                                  prev.map((x) =>
                                    x.id === nt.id ? { ...x, selected: e.target.checked } : x,
                                  ),
                                )
                              }
                              className="mt-1.5 h-3.5 w-3.5 shrink-0 accent-[#2563EB]"
                            />
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-12">
                                <input
                                  type="text"
                                  value={nt.title}
                                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                    setNewTodos((prev) =>
                                      prev.map((x) =>
                                        x.id === nt.id ? { ...x, title: e.target.value } : x,
                                      ),
                                    )
                                  }
                                  placeholder="待办标题"
                                  className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-xs font-medium text-[#1E293B] sm:col-span-7"
                                />
                                <input
                                  type="text"
                                  value={nt.dueDate}
                                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                    setNewTodos((prev) =>
                                      prev.map((x) =>
                                        x.id === nt.id ? { ...x, dueDate: e.target.value } : x,
                                      ),
                                    )
                                  }
                                  placeholder="截止（如 YYYY-MM-DD）"
                                  className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-[11px] text-[#1E293B] sm:col-span-3"
                                />
                                <select
                                  value={nt.priority}
                                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                                    setNewTodos((prev) =>
                                      prev.map((x) =>
                                        x.id === nt.id
                                          ? { ...x, priority: e.target.value as RadarPriority }
                                          : x,
                                      ),
                                    )
                                  }
                                  className="h-7 rounded border border-[#CBD5E1] bg-white px-1.5 text-[11px] text-[#1E293B] sm:col-span-2"
                                >
                                  <option value="high">高优先级</option>
                                  <option value="medium">中优先级</option>
                                  <option value="low">低优先级</option>
                                </select>
                              </div>
                              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                <input
                                  type="text"
                                  value={nt.prepare}
                                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                    setNewTodos((prev) =>
                                      prev.map((x) =>
                                        x.id === nt.id ? { ...x, prepare: e.target.value } : x,
                                      ),
                                    )
                                  }
                                  placeholder="需准备（可选）"
                                  className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-[11px] text-[#475569]"
                                />
                                <input
                                  type="text"
                                  value={nt.askWho}
                                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                                    setNewTodos((prev) =>
                                      prev.map((x) =>
                                        x.id === nt.id ? { ...x, askWho: e.target.value } : x,
                                      ),
                                    )
                                  }
                                  placeholder="需沟通对象与问题（可选）"
                                  className="h-7 rounded border border-[#CBD5E1] bg-white px-2 text-[11px] text-[#475569]"
                                />
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
                                <div className="flex items-center gap-2">
                                  {nt.sourceLabel ? <span>来源：{nt.sourceLabel}</span> : null}
                                  {nt.sourceContext ? (
                                    <button
                                      type="button"
                                      onClick={() => toggleCtx(nt.id)}
                                      className="cursor-pointer text-[#2563EB] hover:underline"
                                    >
                                      {ctxOpen ? '收起原文' : '看原文'}
                                    </button>
                                  ) : null}
                                  {url ? (
                                    <a
                                      href={url}
                                      target={shouldOpenBlank(nt.sourceUrl) ? '_blank' : '_self'}
                                      rel="noopener noreferrer"
                                      className="text-[#2563EB] hover:underline"
                                    >
                                      打开会话
                                    </a>
                                  ) : null}
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setNewTodos((prev) => prev.filter((x) => x.id !== nt.id))
                                  }
                                  className="cursor-pointer text-[#94A3B8] hover:text-[#DC2626]"
                                >
                                  移除
                                </button>
                              </div>
                              {ctxOpen && nt.sourceContext ? (
                                <div className="whitespace-pre-wrap rounded border border-[#E2E8F0] bg-white px-2.5 py-2 text-[11px] text-[#475569] break-words [overflow-wrap:anywhere]">
                                  {renderRichText(nt.sourceContext, { toLingxiUrl, shouldOpenBlank })}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3">
          <div className="text-[11px] text-[#64748B] tabular-nums">
            {hasPreview
              ? `将应用：${selectedLogsCount} 条进展 · 关联 ${selectedMatchedCount} 项待办 · 新建 ${selectedNewTodosCount} 项待办`
              : '完成扫描预览后可一键写入看板'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="h-8 cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-3.5 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9] disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={applying || !name.trim() || !hasPreview}
              onClick={() => void handleApply()}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-[#2563EB] px-4 text-xs font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{applying ? '保存中...' : isNewMode ? '确认创建并应用' : '确认应用到事项'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
