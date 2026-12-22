import React, { useEffect, useRef, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import { toast } from 'sonner';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AssistantChatMessage,
  AssistantExecuteResponse,
  AssistantFeishuAction,
  AssistantFeishuSearchResultDto,
  AssistantOperation,
  AssistantOperationType,
  AssistantPlanResponse,
  SyncStatusDto,
} from '@shared/api.interface';
import { radarApi } from '@/api';
import { getApiErrorMessage } from '@/lib/api-error';

interface AiWorkbenchDrawerProps {
  open: boolean;
  onClose: () => void;
  onBoardRefresh: () => Promise<void>;
  onTriggerFeishuSync: () => Promise<void>;
  syncStatus: SyncStatusDto | null;
  isRemoteSyncActive: boolean;
  onOpenLlmSettings: () => void;
}

interface WorkbenchProposalState {
  operations: AssistantOperation[];
  selectedIds: Record<string, boolean>;
  executing: boolean;
  executedResult: AssistantExecuteResponse | null;
}

interface WorkbenchFeishuTaskState {
  action: AssistantFeishuAction;
  status: 'pending' | 'running' | 'done' | 'error';
  message: string;
  staleHint?: boolean;
  result?: AssistantFeishuSearchResultDto | null;
}

interface WorkbenchTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  engine?: string;
  warnings?: string[];
  errorText?: string;
  needLlmSetup?: boolean;
  feishuTask?: WorkbenchFeishuTaskState;
  proposal?: WorkbenchProposalState;
}

const QUICK_PROMPTS: ReadonlyArray<{ label: string; text: string }> = [
  { label: '同步最新飞书', text: '同步最新飞书消息并刷新看板' },
  {
    label: '搜近7天沟通记录拆待办',
    text: '去飞书搜一下最近7天我和产品/研发同学聊的新版本排期，帮我整理成子需求和待办',
  },
  { label: '提炼早会重点', text: '帮我汇总现在早会区域和高优待办里今天要同步的重点' },
  { label: '排查卡点与临期', text: '帮我梳理目前有卡点或快到期的事项与待办，给出跟进建议' },
];

function opBadgeMeta(type: AssistantOperationType): { label: string; cls: string } {
  switch (type) {
    case 'create_item':
      return {
        label: '新建待办',
        cls: 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]',
      };
    case 'update_item':
      return {
        label: '修改待办',
        cls: 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]',
      };
    case 'create_topic':
      return {
        label: '新建事项',
        cls: 'border-[#C7D2FE] bg-[#EEF2FF] text-[#4338CA]',
      };
    case 'update_topic':
      return {
        label: '修改事项',
        cls: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]',
      };
    case 'add_topic_log':
      return {
        label: '追加进展',
        cls: 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]',
      };
  }
}

function statusText(status?: string): string {
  if (status === 'blocked') return '有卡点';
  if (status === 'on_hold') return '已挂起';
  return '推进中';
}

function priorityText(p?: string): string {
  if (p === 'high') return '高优';
  if (p === 'low') return '低优';
  return '中优';
}

function buildOperationTags(op: AssistantOperation): string[] {
  const tags: string[] = [];
  if (op.type === 'create_item') {
    tags.push(op.section === 'standup' ? '早会' : '待办');
    if (op.category) tags.push(op.category);
    if (op.subTag) tags.push(op.subTag);
    if (op.priority) tags.push(priorityText(op.priority));
    if (op.dueDate) tags.push(`截止 ${op.dueDate}`);
    if (op.topicRefName) tags.push(`关联：${op.topicRefName}`);
    if (op.askWho) tags.push(`沟通：${op.askWho}`);
  } else if (op.type === 'update_item') {
    if (op.category) tags.push(`分类→${op.category}`);
    if (op.subTag) tags.push(`标签→${op.subTag}`);
    if (op.priority) tags.push(`优先级→${priorityText(op.priority)}`);
    if (op.dueDate) tags.push(`截止→${op.dueDate}`);
    if (op.topicRefName) tags.push(`归属→${op.topicRefName}`);
    if (op.onHold === true) tags.push('设为挂起');
    if (op.onHold === false) tags.push('取消挂起');
    if (op.done === true) tags.push('标记完成');
    if (op.done === false) tags.push('恢复未完成');
  } else if (op.type === 'create_topic') {
    if (op.category) tags.push(op.category);
    if (op.parentRefName) tags.push(`归入：${op.parentRefName}`);
    if (op.status) tags.push(statusText(op.status));
    if (op.leadOwner) tags.push(`负责人：${op.leadOwner}`);
    if (op.contacts && op.contacts.length > 0) {
      tags.push(`沟通人 ${op.contacts.length} 位`);
    }
  } else if (op.type === 'update_topic') {
    if (op.name) tags.push(`标题→${op.name}`);
    if (op.category) tags.push(`分类→${op.category}`);
    if (op.parentRefName) tags.push(`父目录→${op.parentRefName}`);
    if (op.status) tags.push(`状态→${statusText(op.status)}`);
    if (op.leadOwner) tags.push(`负责人→${op.leadOwner}`);
  } else if (op.type === 'add_topic_log') {
    if (op.topicRefName) tags.push(op.topicRefName);
    if (op.logDate) tags.push(op.logDate);
  }
  return tags;
}

export default function AiWorkbenchDrawer({
  open,
  onClose,
  onBoardRefresh,
  onTriggerFeishuSync,
  syncStatus,
  isRemoteSyncActive,
  onOpenLlmSettings,
}: AiWorkbenchDrawerProps) {
  const [turns, setTurns] = useState<WorkbenchTurn[]>([]);
  const [inputText, setInputText] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [activeFullSyncTurnId, setActiveFullSyncTurnId] = useState<string>('');
  const [activeSearchTurnId, setActiveSearchTurnId] = useState<string>('');
  const [activeSearchReqId, setActiveSearchReqId] = useState<string>('');
  const [activePlanTurnId, setActivePlanTurnId] = useState<string>('');
  const [activePlanReqId, setActivePlanReqId] = useState<string>('');

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const turnsRef = useRef<WorkbenchTurn[]>([]);
  const searchStartAtRef = useRef<number>(0);
  const planStartAtRef = useRef<number>(0);
  const syncStartedSeenRef = useRef<boolean>(false);

  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [turns, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && typeof window !== 'undefined' && window.innerWidth < 1024) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const updateTurnById = (turnId: string, updater: (prev: WorkbenchTurn) => WorkbenchTurn) => {
    setTurns((prev: WorkbenchTurn[]) => prev.map((t) => (t.id === turnId ? updater(t) : t)));
  };

  useEffect(() => {
    if (!activeFullSyncTurnId || !syncStatus) return;
    if (syncStatus.status === 'pending' || syncStatus.status === 'running') {
      syncStartedSeenRef.current = true;
      updateTurnById(activeFullSyncTurnId, (t) => ({
        ...t,
        feishuTask: t.feishuTask
          ? {
              ...t.feishuTask,
              status: syncStatus.status === 'running' ? 'running' : 'pending',
              message: syncStatus.message || '正在同步飞书消息...',
            }
          : undefined,
      }));
      return;
    }

    if (syncStartedSeenRef.current && (syncStatus.status === 'done' || syncStatus.status === 'error')) {
      const doneTurnId = activeFullSyncTurnId;
      syncStartedSeenRef.current = false;
      setActiveFullSyncTurnId('');
      updateTurnById(doneTurnId, (t) => ({
        ...t,
        feishuTask: t.feishuTask
          ? {
              ...t.feishuTask,
              status: syncStatus.status === 'done' ? 'done' : 'error',
              message:
                syncStatus.message ||
                (syncStatus.status === 'done' ? '飞书全量同步已完成' : '飞书同步失败'),
            }
          : undefined,
      }));
      if (syncStatus.status === 'done') {
        void onBoardRefresh();
      }
    }
  }, [activeFullSyncTurnId, syncStatus, onBoardRefresh]);

  const applyPlanResponse = async (turnId: string, plan: AssistantPlanResponse) => {
    if (plan.localPlanJob?.requestId) {
      planStartAtRef.current = Date.now();
      setActivePlanTurnId(turnId);
      setActivePlanReqId(plan.localPlanJob.requestId);
      updateTurnById(turnId, (t) => ({
        ...t,
        text: plan.localPlanJob?.message || '云端暂未配置模型 API，已自动转交电脑端大模型处理...',
        engine: undefined,
        warnings: plan.warnings,
      }));
      return;
    }

    if (plan.feishuAction?.type === 'full_sync') {
      syncStartedSeenRef.current = false;
      setActiveFullSyncTurnId(turnId);
      updateTurnById(turnId, (t) => ({
        ...t,
        text: plan.reply || '已发起飞书全量同步，完成后会自动刷新左侧看板。',
        engine: plan.engine,
        warnings: plan.warnings,
        feishuTask: {
          action: plan.feishuAction!,
          status: isRemoteSyncActive ? 'running' : 'pending',
          message: isRemoteSyncActive ? '飞书同步正在执行中...' : '正在下发全量同步指令...',
        },
      }));
      if (!isRemoteSyncActive) {
        await onTriggerFeishuSync();
      } else {
        syncStartedSeenRef.current = true;
      }
      setBusy(false);
      return;
    }

    if (plan.feishuAction?.type === 'search_feishu') {
      const action = plan.feishuAction;
      updateTurnById(turnId, (t) => ({
        ...t,
        text: plan.reply || '收到，正在派发电脑端去飞书检索相关聊天记录...',
        engine: plan.engine,
        warnings: plan.warnings,
        feishuTask: {
          action,
          status: 'pending',
          message: '正在向电脑端发送检索指令...',
        },
      }));
      const job = await radarApi.startAssistantFeishuSearch({
        queries: action.queries,
        personName: action.personName,
        chatName: action.chatName,
        lookbackDays: action.lookbackDays ?? 7,
      });
      searchStartAtRef.current = Date.now();
      setActiveSearchTurnId(turnId);
      setActiveSearchReqId(job.requestId);
      return;
    }

    const selectedMap: Record<string, boolean> = {};
    for (const op of plan.operations) {
      selectedMap[op.opId] = true;
    }
    updateTurnById(turnId, (t) => ({
      ...t,
      text: plan.reply,
      engine: plan.engine,
      warnings: [...(t.warnings ?? []), ...plan.warnings],
      proposal:
        plan.operations.length > 0
          ? {
              operations: plan.operations,
              selectedIds: selectedMap,
              executing: false,
              executedResult: null,
            }
          : undefined,
    }));
    setBusy(false);
  };

  // Poll local daemon assistant plan job when cloud LLM config is absent or unreachable
  useEffect(() => {
    if (!activePlanTurnId || !activePlanReqId) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      if (cancelled) return;
      try {
        const job = await radarApi.fetchAssistantPlanJobStatus();
        if (cancelled) return;
        if (job.requestId && job.requestId !== activePlanReqId) return;

        if (job.status === 'pending' || job.status === 'running') {
          const waitHint =
            job.status === 'pending' && Date.now() - planStartAtRef.current > 15000
              ? '（等待较久，请确认公司电脑在线且本地同步守护进程正在运行）'
              : '';
          updateTurnById(activePlanTurnId, (t) => ({
            ...t,
            text: `${job.message || '电脑端大模型正在处理中...'}${waitHint}`,
          }));
          return;
        }

        window.clearInterval(timer);
        const turnId = activePlanTurnId;
        setActivePlanTurnId('');
        setActivePlanReqId('');

        if (job.status === 'error' || !job.result) {
          const errMsg = job.message || '电脑端大模型规划失败';
          const needSetup =
            errMsg.includes('模型设置') ||
            errMsg.includes('API Key') ||
            errMsg.includes('守护进程');
          updateTurnById(turnId, (t) => ({
            ...t,
            text: '暂时无法完成规划。',
            errorText: errMsg,
            needLlmSetup: needSetup,
          }));
          setBusy(false);
          return;
        }

        try {
          await applyPlanResponse(turnId, job.result);
        } catch (err) {
          if (!cancelled) {
            updateTurnById(turnId, (t) => ({
              ...t,
              text: '暂时无法完成规划。',
              errorText: getApiErrorMessage(err, '处理规划结果失败，请稍后重试'),
            }));
            setBusy(false);
          }
        }
      } catch (err) {
        logger.warn('轮询本地 AI 规划状态失败', err);
      }
    }, 1200);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activePlanTurnId, activePlanReqId]);

  useEffect(() => {
    if (!activeSearchTurnId || !activeSearchReqId) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      if (cancelled) return;
      try {
        const job = await radarApi.fetchAssistantFeishuSearchStatus();
        if (cancelled) return;
        if (job.requestId && job.requestId !== activeSearchReqId) return;

        const staleHint =
          job.status === 'pending' && Date.now() - searchStartAtRef.current > 18000;

        if (job.status === 'pending' || job.status === 'running') {
          updateTurnById(activeSearchTurnId, (t) => ({
            ...t,
            feishuTask: t.feishuTask
              ? {
                  ...t.feishuTask,
                  status: job.status === 'running' ? 'running' : 'pending',
                  message: job.message || '正在检索飞书会话...',
                  staleHint,
                }
              : undefined,
          }));
          return;
        }

        window.clearInterval(timer);
        const turnId = activeSearchTurnId;
        setActiveSearchTurnId('');
        setActiveSearchReqId('');

        if (job.status === 'error' || !job.result) {
          updateTurnById(turnId, (t) => ({
            ...t,
            feishuTask: t.feishuTask
              ? {
                  ...t.feishuTask,
                  status: 'error',
                  message: job.message || '飞书定向检索失败',
                  staleHint: false,
                }
              : undefined,
          }));
          setBusy(false);
          return;
        }

        const searchResult = job.result;
        updateTurnById(turnId, (t) => ({
          ...t,
          text: `已检索到 ${searchResult.messageCount} 条飞书消息（涉及 ${searchResult.chatCount} 个会话、${searchResult.docs.length} 篇文档），正在为你整理看板变更方案...`,
          feishuTask: t.feishuTask
            ? {
                ...t.feishuTask,
                status: 'done',
                message: job.message || `已检索 ${searchResult.messageCount} 条消息`,
                staleHint: false,
                result: searchResult,
              }
            : undefined,
        }));

        const snapshot = turnsRef.current;
        const turnIdx = snapshot.findIndex((t) => t.id === turnId);
        let originalUserPrompt = '请根据以上飞书检索结果整理待办与事项变更';
        for (let i = turnIdx - 1; i >= 0; i -= 1) {
          if (snapshot[i].role === 'user') {
            originalUserPrompt = snapshot[i].text;
            break;
          }
        }
        const historyBefore: AssistantChatMessage[] = snapshot
          .slice(0, Math.max(0, turnIdx - 1))
          .slice(-8)
          .map((t) => ({ role: t.role, content: t.text }));

        try {
          const plan = await radarApi.planAssistant({
            message: originalUserPrompt,
            history: historyBefore,
            feishuContext: searchResult,
          });
          if (cancelled) return;
          if (plan.localPlanJob?.requestId) {
            await applyPlanResponse(turnId, plan);
            return;
          }
          const selectedMap: Record<string, boolean> = {};
          for (const op of plan.operations) {
            selectedMap[op.opId] = true;
          }
          updateTurnById(turnId, (t) => ({
            ...t,
            text: plan.reply,
            engine: plan.engine,
            warnings: [...(t.warnings ?? []), ...plan.warnings],
            proposal:
              plan.operations.length > 0
                ? {
                    operations: plan.operations,
                    selectedIds: selectedMap,
                    executing: false,
                    executedResult: null,
                  }
                : undefined,
          }));
          setBusy(false);
        } catch (err) {
          if (!cancelled) {
            updateTurnById(turnId, (t) => ({
              ...t,
              errorText: getApiErrorMessage(err, '整理飞书检索结果失败，请稍后重试'),
            }));
            setBusy(false);
          }
        }
      } catch (err) {
        logger.warn('轮询飞书定向检索状态失败', err);
      }
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeSearchTurnId, activeSearchReqId]);

  const handleSend = async (overrideText?: string) => {
    const prompt = (overrideText ?? inputText).trim();
    if (!prompt || busy) return;

    if (!overrideText) {
      setInputText('');
    }
    const userTurnId = `u_${Date.now()}`;
    const assistantTurnId = `a_${Date.now() + 1}`;
    const history: AssistantChatMessage[] = turnsRef.current.slice(-8).map((t) => ({
      role: t.role,
      content: t.text,
    }));

    setTurns((prev: WorkbenchTurn[]) => [
      ...prev,
      { id: userTurnId, role: 'user', text: prompt },
      { id: assistantTurnId, role: 'assistant', text: '正在结合看板数据思考中...' },
    ]);
    setBusy(true);

    try {
      const plan = await radarApi.planAssistant({
        message: prompt,
        history,
      });
      await applyPlanResponse(assistantTurnId, plan);
    } catch (err) {
      const errMsg = getApiErrorMessage(err, '规划请求失败，请稍后重试');
      const needSetup =
        errMsg.includes('模型设置') || errMsg.includes('API Key') || errMsg.includes('模型');
      updateTurnById(assistantTurnId, (t) => ({
        ...t,
        text: '暂时无法完成规划。',
        errorText: errMsg,
        needLlmSetup: needSetup,
      }));
      setBusy(false);
    }
  };

  const toggleProposalOp = (turnId: string, opId: string) => {
    updateTurnById(turnId, (t) => {
      if (!t.proposal || t.proposal.executing || t.proposal.executedResult) return t;
      return {
        ...t,
        proposal: {
          ...t.proposal,
          selectedIds: {
            ...t.proposal.selectedIds,
            [opId]: !t.proposal.selectedIds[opId],
          },
        },
      };
    });
  };

  const setAllProposalOps = (turnId: string, checked: boolean) => {
    updateTurnById(turnId, (t) => {
      if (!t.proposal || t.proposal.executing || t.proposal.executedResult) return t;
      const next: Record<string, boolean> = {};
      for (const op of t.proposal.operations) {
        next[op.opId] = checked;
      }
      return {
        ...t,
        proposal: {
          ...t.proposal,
          selectedIds: next,
        },
      };
    });
  };

  const handleExecuteProposal = async (turnId: string) => {
    const turn = turnsRef.current.find((t) => t.id === turnId);
    if (!turn?.proposal || turn.proposal.executing || turn.proposal.executedResult) return;

    const chosen = turn.proposal.operations.filter((op) => turn.proposal?.selectedIds[op.opId]);
    if (chosen.length === 0) {
      toast.error('请至少勾选一项要执行的变更');
      return;
    }

    updateTurnById(turnId, (t) =>
      t.proposal ? { ...t, proposal: { ...t.proposal, executing: true } } : t,
    );

    try {
      const res = await radarApi.executeAssistant({ operations: chosen });
      updateTurnById(turnId, (t) =>
        t.proposal
          ? { ...t, proposal: { ...t.proposal, executing: false, executedResult: res } }
          : t,
      );
      await onBoardRefresh();
      if (res.failedCount === 0) {
        toast.success(`已成功应用 ${res.appliedCount} 项看板变更`);
      } else {
        toast.warning(`已应用 ${res.appliedCount} 项，另有 ${res.failedCount} 项未成功`);
      }
    } catch (err) {
      const msg = getApiErrorMessage(err, '执行失败，请稍后重试');
      updateTurnById(turnId, (t) =>
        t.proposal ? { ...t, proposal: { ...t.proposal, executing: false } } : t,
      );
      toast.error(`执行失败：${msg}`);
    }
  };

  if (!open) return null;

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-[#0F172A]/25 backdrop-blur-[1px] transition-opacity lg:hidden"
      />

      <aside
        aria-label="AI 工作台"
        className="fixed inset-y-0 right-0 z-40 flex h-full w-full flex-col border-l border-[#E2E8F0] bg-[#F8FAFC] shadow-2xl sm:w-[420px] lg:z-30 lg:w-[400px] lg:shadow-lg xl:w-[440px]"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#E2E8F0] bg-white px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-[#1E293B]">AI 工作台</h2>
              <p className="truncate text-[11px] text-[#64748B]">
                口述同步飞书、查聊天拆需求或修改待办
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {turns.length > 0 ? (
              <button
                type="button"
                title="清空对话"
                disabled={busy}
                onClick={() => {
                  setTurns([]);
                  setActiveFullSyncTurnId('');
                  setActiveSearchTurnId('');
                  setActiveSearchReqId('');
                  setActivePlanTurnId('');
                  setActivePlanReqId('');
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" />
                <span>清空</span>
              </button>
            ) : null}
            <button
              type="button"
              title="收起 AI 工作台"
              aria-label="收起 AI 工作台"
              onClick={onClose}
              className="cursor-pointer rounded-md p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4">
          {turns.length === 0 ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-[#BFDBFE] bg-white p-3.5 text-xs leading-relaxed text-[#475569]">
                <p className="font-semibold text-[#1E293B]">可以直接让我帮你做这些事：</p>
                <ul className="mt-1.5 space-y-1 text-[#475569]">
                  <li>- 同步飞书最新消息，或定向搜索某人/某群近期聊天记录</li>
                  <li>- 新增、修改、挂起待办，或按版本把需求拆成子文件夹</li>
                  <li>- 汇总早会发言重点、卡点排查或为事项补充进展记录</li>
                </ul>
                <p className="mt-2 text-[11px] text-[#94A3B8]">
                  安全提示：所有修改待办/事项操作都会先给你展示预览勾选卡片，确认后才会写入。
                </p>
              </div>

              <div>
                <p className="mb-2 text-[11px] font-medium text-[#64748B]">快捷指令（点击即发）</p>
                <div className="grid grid-cols-1 gap-2">
                  {QUICK_PROMPTS.map((qp) => (
                    <button
                      key={qp.label}
                      type="button"
                      onClick={() => void handleSend(qp.text)}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2.5 text-left text-xs transition hover:border-[#93C5FD] hover:bg-[#EFF6FF]/60"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[#1E293B]">{qp.label}</div>
                        <div className="mt-0.5 truncate text-[11px] text-[#64748B]">{qp.text}</div>
                      </div>
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            turns.map((turn) => {
              if (turn.role === 'user') {
                return (
                  <div key={turn.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#2563EB] px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-line text-white shadow-xs">
                      {turn.text}
                    </div>
                  </div>
                );
              }

              const proposal = turn.proposal;
              const selectedCount = proposal
                ? proposal.operations.filter((op) => proposal.selectedIds[op.opId]).length
                : 0;
              const isThinkingOnly =
                busy &&
                (turn.text === '正在结合看板数据思考中...' || turn.id === activePlanTurnId) &&
                !turn.feishuTask &&
                !turn.errorText;

              return (
                <div key={turn.id} className="space-y-2">
                  <div className="rounded-2xl rounded-tl-sm border border-[#E2E8F0] bg-white px-3.5 py-2.5 text-xs leading-relaxed text-[#1E293B] shadow-2xs">
                    {isThinkingOnly ? (
                      <div className="flex items-center gap-2 text-[#64748B]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#2563EB]" />
                        <span>{turn.text}</span>
                      </div>
                    ) : (
                      <div className="whitespace-pre-line">{turn.text}</div>
                    )}

                    {turn.warnings && turn.warnings.length > 0 ? (
                      <div className="mt-2 space-y-1 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#B45309]">
                        {turn.warnings.map((w, idx) => (
                          <div key={idx}>- {w}</div>
                        ))}
                      </div>
                    ) : null}

                    {turn.errorText ? (
                      <div className="mt-2 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-2 text-[11px] text-[#DC2626]">
                        <div className="flex items-start gap-1.5">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{turn.errorText}</span>
                        </div>
                        {turn.needLlmSetup ? (
                          <button
                            type="button"
                            onClick={onOpenLlmSettings}
                            className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded border border-[#FECACA] bg-white px-2 py-1 text-[11px] font-medium text-[#1E293B] hover:bg-[#F8FAFC]"
                          >
                            <Settings2 className="h-3 w-3" />
                            <span>打开模型设置</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    {turn.feishuTask ? (
                      <div
                        className={`mt-2.5 rounded-lg border px-3 py-2 text-[11px] ${
                          turn.feishuTask.status === 'done'
                            ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                            : turn.feishuTask.status === 'error'
                              ? 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]'
                              : 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-medium">
                          {turn.feishuTask.status === 'done' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          ) : turn.feishuTask.status === 'error' ? (
                            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
                          )}
                          <span>
                            {turn.feishuTask.action.type === 'full_sync'
                              ? '飞书全量同步'
                              : '飞书定向检索'}
                          </span>
                        </div>
                        <div className="mt-1">{turn.feishuTask.message}</div>
                        {turn.feishuTask.staleHint ? (
                          <div className="mt-1 text-[11px] text-[#B45309]">
                            等待较久，请确认公司电脑在线且本地同步进程运行正常。
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {turn.engine ? (
                      <div className="mt-1.5 text-[10px] text-[#94A3B8]">引擎：{turn.engine}</div>
                    ) : null}
                  </div>

                  {proposal ? (
                    <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 shadow-xs">
                      <div className="mb-2 flex items-center justify-between gap-2 border-b border-[#F1F5F9] pb-2">
                        <span className="text-xs font-semibold text-[#1E293B]">
                          待确认变更（已选 {selectedCount}/{proposal.operations.length} 项）
                        </span>
                        {!proposal.executedResult ? (
                          <div className="flex items-center gap-2 text-[11px]">
                            <button
                              type="button"
                              disabled={proposal.executing}
                              onClick={() => setAllProposalOps(turn.id, true)}
                              className="cursor-pointer text-[#2563EB] hover:underline disabled:opacity-50"
                            >
                              全选
                            </button>
                            <button
                              type="button"
                              disabled={proposal.executing}
                              onClick={() => setAllProposalOps(turn.id, false)}
                              className="cursor-pointer text-[#64748B] hover:underline disabled:opacity-50"
                            >
                              清空
                            </button>
                          </div>
                        ) : null}
                      </div>

                      <div className="space-y-2">
                        {proposal.operations.map((op) => {
                          const checked = Boolean(proposal.selectedIds[op.opId]);
                          const badge = opBadgeMeta(op.type);
                          const tags = buildOperationTags(op);
                          const execItem = proposal.executedResult?.results.find(
                            (r) => r.opId === op.opId,
                          );
                          return (
                            <label
                              key={op.opId}
                              className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs transition ${
                                proposal.executedResult
                                  ? 'cursor-default border-[#E2E8F0] bg-[#F8FAFC]/70'
                                  : checked
                                    ? 'cursor-pointer border-[#BFDBFE] bg-[#EFF6FF]/35'
                                    : 'cursor-pointer border-[#E2E8F0] bg-white opacity-65'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={proposal.executing || Boolean(proposal.executedResult)}
                                onChange={() => toggleProposalOp(turn.id, op.opId)}
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#2563EB]"
                              />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                                  >
                                    {badge.label}
                                  </span>
                                  <span className="font-medium text-[#1E293B] break-words [overflow-wrap:anywhere]">
                                    {op.summary}
                                  </span>
                                </div>

                                {op.title && !op.summary.includes(op.title.slice(0, 12)) ? (
                                  <div className="text-[11px] whitespace-pre-line text-[#475569] break-words [overflow-wrap:anywhere]">
                                    {op.title}
                                  </div>
                                ) : null}
                                {op.content ? (
                                  <div className="text-[11px] whitespace-pre-line text-[#475569] break-words [overflow-wrap:anywhere]">
                                    {op.content}
                                  </div>
                                ) : null}

                                {tags.length > 0 ? (
                                  <div className="flex flex-wrap gap-1">
                                    {tags.map((tg, i) => (
                                      <span
                                        key={i}
                                        className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#475569]"
                                      >
                                        {tg}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}

                                {execItem ? (
                                  <div
                                    className={`text-[11px] font-medium ${
                                      execItem.ok ? 'text-[#059669]' : 'text-[#DC2626]'
                                    }`}
                                  >
                                    {execItem.ok
                                      ? '已写入看板'
                                      : `执行失败：${execItem.error || '未知错误'}`}
                                  </div>
                                ) : null}
                              </div>
                            </label>
                          );
                        })}
                      </div>

                      <div className="mt-3 flex items-center justify-end gap-2">
                        {proposal.executedResult ? (
                          <div className="inline-flex items-center gap-1.5 rounded-md border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-1.5 text-xs font-medium text-[#047857]">
                            <Check className="h-3.5 w-3.5" />
                            <span>
                              已执行：成功 {proposal.executedResult.appliedCount} 项
                              {proposal.executedResult.failedCount > 0
                                ? `，失败 ${proposal.executedResult.failedCount} 项`
                                : ''}
                            </span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={proposal.executing || selectedCount === 0}
                            onClick={() => void handleExecuteProposal(turn.id)}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#2563EB] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {proposal.executing ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>写入中...</span>
                              </>
                            ) : (
                              <>
                                <Check className="h-3.5 w-3.5" />
                                <span>确认执行（{selectedCount} 项）</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
          <div ref={listEndRef} />
        </div>

        <div className="shrink-0 border-t border-[#E2E8F0] bg-white p-3">
          <div className="flex items-end gap-2 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-2 focus-within:border-[#2563EB] focus-within:bg-white">
            <textarea
              ref={inputRef}
              rows={2}
              value={inputText}
              disabled={busy}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setInputText(e.target.value)}
              onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="说一句你的需求（Enter 发送，Shift+Enter 换行）..."
              className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent text-xs leading-relaxed text-[#1E293B] outline-none placeholder:text-[#94A3B8] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={busy || !inputText.trim()}
              onClick={() => void handleSend()}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#2563EB] px-3 text-xs font-medium text-white transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>发送</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
