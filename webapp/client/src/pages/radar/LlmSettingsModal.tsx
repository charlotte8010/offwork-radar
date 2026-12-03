import React, { useEffect, useMemo, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import {
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Loader2,
  PlugZap,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type {
  FetchLlmModelsResponse,
  LlmConfigDto,
  LlmProvider,
  TestLlmConfigResponse,
  UpsertLlmSiteRequest,
} from '@shared/api.interface';
import { radarApi } from '@/api';

interface LlmSettingsModalProps {
  onClose: () => void;
}

interface BuiltinSiteOption {
  id: string;
  label: string;
  apiBase: string;
  model: string;
}

interface CustomSiteState {
  id: string;
  name: string;
  apiBase: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  pendingApiKey: string;
  clearApiKey: boolean;
}

const BUILTIN_SITES: readonly BuiltinSiteOption[] = [
  { id: 'deepseek', label: 'DeepSeek', apiBase: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI 官方', apiBase: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    apiBase: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    apiBase: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-72B-Instruct',
  },
  {
    id: 'qwen',
    label: '通义千问',
    apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
];

const MODEL_SUGGESTIONS: readonly string[] = [
  'deepseek-chat',
  'gpt-4o-mini',
  'gpt-4.1-mini',
  'claude-sonnet-4-20250514',
  'claude-3-5-haiku-20241022',
  'Qwen/Qwen2.5-72B-Instruct',
  'qwen-plus',
];

function extractApiError(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null) {
    const shaped = err as {
      response?: {
        data?: {
          message?: string;
          error?: { message?: string; fieldErrors?: Record<string, string[]> };
        };
      };
      message?: string;
    };
    const nested = shaped.response?.data?.error?.message || shaped.response?.data?.message;
    if (nested) return nested;
    const fieldErrors = shaped.response?.data?.error?.fieldErrors;
    if (fieldErrors) {
      const firstList = Object.values(fieldErrors)[0];
      if (Array.isArray(firstList) && firstList[0]) return firstList[0];
    }
    if (shaped.message) return shaped.message;
  }
  return fallback;
}

function maskKeyPreview(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export default function LlmSettingsModal({ onClose }: LlmSettingsModalProps) {
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [testing, setTesting] = useState<boolean>(false);
  const [fetchingModels, setFetchingModels] = useState<boolean>(false);

  const [provider, setProvider] = useState<LlmProvider>('auto');
  const [apiBase, setApiBase] = useState<string>('');
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [showKey, setShowKey] = useState<boolean>(false);
  const [hasApiKey, setHasApiKey] = useState<boolean>(false);
  const [apiKeyMasked, setApiKeyMasked] = useState<string>('');
  const [clearApiKey, setClearApiKey] = useState<boolean>(false);
  const [model, setModel] = useState<string>('');
  const [timeoutSec, setTimeoutSec] = useState<number>(45);
  const [updatedAt, setUpdatedAt] = useState<string>('');

  // Multi-site management
  const [activeSiteId, setActiveSiteId] = useState<string>('');
  const [customSites, setCustomSites] = useState<CustomSiteState[]>([]);
  const [showAddSite, setShowAddSite] = useState<boolean>(false);
  const [newSiteName, setNewSiteName] = useState<string>('');
  const [newSiteBase, setNewSiteBase] = useState<string>('');
  const [newSiteModel, setNewSiteModel] = useState<string>('');
  const [newSiteKey, setNewSiteKey] = useState<string>('');

  // Fetched models panel
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [showModelsPanel, setShowModelsPanel] = useState<boolean>(false);
  const [modelFilter, setModelFilter] = useState<string>('');

  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const hydrateFromDto = (cfg: LlmConfigDto) => {
    setProvider(cfg.provider);
    setApiBase(cfg.apiBase);
    setModel(cfg.model);
    setTimeoutSec(cfg.timeoutSec || 45);
    setHasApiKey(cfg.hasApiKey);
    setApiKeyMasked(cfg.apiKeyMasked);
    setUpdatedAt(cfg.updatedAt);
    setActiveSiteId(cfg.activeSiteId || '');
    setCustomSites(
      (cfg.customSites || []).map((s) => ({
        id: s.id,
        name: s.name,
        apiBase: s.apiBase,
        model: s.model,
        hasApiKey: s.hasApiKey,
        apiKeyMasked: s.apiKeyMasked,
        pendingApiKey: '',
        clearApiKey: false,
      })),
    );
  };

  useEffect(() => {
    let mounted = true;
    radarApi
      .fetchLlmConfig()
      .then((cfg: LlmConfigDto) => {
        if (!mounted) return;
        hydrateFromDto(cfg);
      })
      .catch((err: unknown) => {
        logger.error('加载模型配置失败', err);
        if (mounted) {
          setNotice({ ok: false, text: extractApiError(err, '读取模型配置失败，请稍后重试') });
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !testing && !fetchingModels) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving, testing, fetchingModels]);

  const activeCustomSite: CustomSiteState | undefined = useMemo(
    () => customSites.find((s: CustomSiteState) => s.id === activeSiteId),
    [customSites, activeSiteId],
  );

  const filteredModels: string[] = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter((m: string) => m.toLowerCase().includes(q));
  }, [fetchedModels, modelFilter]);

  const handleSelectBuiltinSite = (site: BuiltinSiteOption) => {
    setActiveSiteId(site.id);
    setProvider('auto');
    setApiBase(site.apiBase);
    setModel(site.model);
    setFetchedModels([]);
    setShowModelsPanel(false);
    setNotice(null);
  };

  const handleSelectCustomSite = (site: CustomSiteState) => {
    setActiveSiteId(site.id);
    setProvider('auto');
    setApiBase(site.apiBase);
    setModel(site.model);
    setApiKeyInput(site.pendingApiKey);
    setHasApiKey(site.hasApiKey);
    setApiKeyMasked(site.apiKeyMasked);
    setClearApiKey(site.clearApiKey);
    setFetchedModels([]);
    setShowModelsPanel(false);
    setNotice(null);
  };

  const handleAddCustomSite = () => {
    const cleanName = newSiteName.trim();
    const cleanBase = newSiteBase.trim();
    const cleanModel = newSiteModel.trim();
    const cleanKey = newSiteKey.trim();

    if (!cleanName) {
      setNotice({ ok: false, text: '请填写自定义站点名称' });
      return;
    }
    if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
      setNotice({ ok: false, text: '自定义站点接口地址需以 http:// 或 https:// 开头' });
      return;
    }

    const newSite: CustomSiteState = {
      id: `site_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName.slice(0, 48),
      apiBase: cleanBase.slice(0, 300),
      model: cleanModel.slice(0, 160),
      hasApiKey: cleanKey.length > 0,
      apiKeyMasked: maskKeyPreview(cleanKey),
      pendingApiKey: cleanKey,
      clearApiKey: false,
    };

    setCustomSites((prev: CustomSiteState[]) => [...prev, newSite]);
    setNewSiteName('');
    setNewSiteBase('');
    setNewSiteModel('');
    setNewSiteKey('');
    setShowAddSite(false);
    handleSelectCustomSite(newSite);
    setNotice({ ok: true, text: `已添加站点「${newSite.name}」，可拉取模型并点击保存设置` });
  };

  const handleDeleteCustomSite = (id: string) => {
    setCustomSites((prev: CustomSiteState[]) => prev.filter((s: CustomSiteState) => s.id !== id));
    if (activeSiteId === id) {
      setActiveSiteId('');
    }
    setNotice(null);
  };

  const handleFetchModels = async () => {
    const cleanBase = apiBase.trim();
    if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
      setNotice({ ok: false, text: '请先填写正确的接口地址（以 http:// 或 https:// 开头）' });
      return;
    }
    setFetchingModels(true);
    setNotice(null);
    try {
      const res: FetchLlmModelsResponse = await radarApi.fetchLlmModels({
        apiBase: cleanBase,
        apiKey: apiKeyInput.trim() || undefined,
        siteId: activeCustomSite ? activeCustomSite.id : undefined,
        timeoutSec,
      });
      setFetchedModels(res.models);
      setModelFilter('');
      setShowModelsPanel(res.models.length > 0);
      setNotice({ ok: res.ok, text: res.message });
    } catch (err: unknown) {
      logger.error('拉取模型失败', err);
      setNotice({ ok: false, text: extractApiError(err, '拉取模型列表失败，请检查地址与网络') });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setNotice(null);
    try {
      const res: TestLlmConfigResponse = await radarApi.testLlmConfig({
        apiBase: apiBase.trim(),
        apiKey: apiKeyInput.trim() || undefined,
        siteId: activeCustomSite ? activeCustomSite.id : undefined,
        model: model.trim(),
        timeoutSec,
      });
      setNotice({ ok: res.ok, text: res.message });
    } catch (err: unknown) {
      logger.error('测试模型连接失败', err);
      setNotice({ ok: false, text: extractApiError(err, '连接测试请求失败，请检查网络或配置') });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const cleanBase = apiBase.trim();
    if (cleanBase && !/^https?:\/\//i.test(cleanBase)) {
      setNotice({ ok: false, text: '接口地址需以 http:// 或 https:// 开头' });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const incomingKey = apiKeyInput.trim();
      const sitesPayload: UpsertLlmSiteRequest[] = customSites.map((s: CustomSiteState) => {
        const isCurrent = s.id === activeSiteId;
        const effectiveKey = isCurrent ? incomingKey || s.pendingApiKey : s.pendingApiKey;
        const effectiveClear = isCurrent ? clearApiKey && !incomingKey : s.clearApiKey;
        return {
          id: s.id,
          name: s.name,
          apiBase: isCurrent && cleanBase ? cleanBase : s.apiBase,
          model: isCurrent ? model.trim() : s.model,
          apiKey: effectiveKey || undefined,
          clearApiKey: effectiveClear,
        };
      });

      const saved: LlmConfigDto = await radarApi.updateLlmConfig({
        provider,
        apiBase: cleanBase,
        apiKey: incomingKey || undefined,
        clearApiKey: clearApiKey && !incomingKey,
        model: model.trim(),
        timeoutSec,
        activeSiteId,
        customSites: sitesPayload,
      });
      hydrateFromDto(saved);
      setApiKeyInput('');
      setClearApiKey(false);
      setNotice({ ok: true, text: '已保存云端模型设置' });
    } catch (err: unknown) {
      logger.error('保存模型配置失败', err);
      setNotice({ ok: false, text: extractApiError(err, '保存失败，请检查输入格式') });
    } finally {
      setSaving(false);
    }
  };

  const busy: boolean = saving || testing || fetchingModels;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="web-llm-modal-title"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-5 shadow-xl"
        onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between border-b border-[#E2E8F0] pb-3">
          <div>
            <h2 id="web-llm-modal-title" className="text-base font-semibold text-[#1E293B]">
              模型与中转站设置
            </h2>
            <p className="mt-0.5 text-xs text-[#64748B]">
              支持内置与自定义多站点管理，以及一键拉取可用模型列表
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭模型设置"
            onClick={onClose}
            disabled={busy}
            className="cursor-pointer rounded p-1 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#64748B]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>正在读取已保存配置...</span>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Site list + Add custom site */}
            <div>
              <div className="mb-1.5 text-xs font-medium text-[#1E293B]">
                站点列表（选择预设或点击 + 自定义添加中转站）
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {BUILTIN_SITES.map((site: BuiltinSiteOption) => {
                  const selected = activeSiteId === site.id;
                  return (
                    <button
                      key={site.id}
                      type="button"
                      onClick={() => handleSelectBuiltinSite(site)}
                      className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs transition ${
                        selected
                          ? 'border-[#2563EB] bg-[#EFF6FF] font-semibold text-[#2563EB]'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#BFDBFE] hover:bg-[#EFF6FF] hover:text-[#2563EB]'
                      }`}
                    >
                      {site.label}
                    </button>
                  );
                })}

                {customSites.map((site: CustomSiteState) => {
                  const selected = activeSiteId === site.id;
                  return (
                    <span
                      key={site.id}
                      className={`inline-flex items-center rounded-md border text-xs transition ${
                        selected
                          ? 'border-[#2563EB] bg-[#EFF6FF] font-semibold text-[#2563EB]'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#BFDBFE]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectCustomSite(site)}
                        className="cursor-pointer px-2.5 py-1"
                      >
                        {site.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`删除站点 ${site.name}`}
                        onClick={() => handleDeleteCustomSite(site.id)}
                        className="cursor-pointer pr-1.5 text-[#94A3B8] hover:text-[#DC2626]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setShowAddSite((v: boolean) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-dashed border-[#93C5FD] bg-[#EFF6FF] px-2.5 py-1 text-xs font-medium text-[#2563EB] transition hover:bg-[#DBEAFE]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>自定义</span>
                </button>
              </div>

              {showAddSite ? (
                <div className="mt-2 space-y-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#1E293B]">新增自定义站点</span>
                    <button
                      type="button"
                      onClick={() => setShowAddSite(false)}
                      className="cursor-pointer text-[11px] text-[#64748B] hover:text-[#1E293B]"
                    >
                      收起
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={newSiteName}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewSiteName(e.target.value)}
                      placeholder="站点名称，如 我的中转站"
                      className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    />
                    <input
                      type="text"
                      value={newSiteModel}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewSiteModel(e.target.value)}
                      placeholder="默认模型（选填）"
                      className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <input
                    type="text"
                    value={newSiteBase}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewSiteBase(e.target.value)}
                    placeholder="接口地址 Base URL，如 https://your-relay.com/v1"
                    className="w-full rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={newSiteKey}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewSiteKey(e.target.value)}
                      placeholder="API Key（选填，也可添加后再填）"
                      autoComplete="off"
                      className="flex-1 rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomSite}
                      className="cursor-pointer rounded-md bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8]"
                    >
                      添加到列表
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Provider Mode */}
            <div>
              <label className="mb-1 block text-xs font-medium text-[#1E293B]" htmlFor="web-llm-provider">
                调用优先级 / 模式
              </label>
              <select
                id="web-llm-provider"
                value={provider}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                  setProvider(e.target.value as LlmProvider)
                }
                className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
              >
                <option value="auto">自动（中转站/OpenAI 兼容优先，失败依次回退）</option>
                <option value="openai_compatible">仅使用中转站 / OpenAI 兼容 API</option>
                <option value="claude_cli">仅使用本地 claude CLI</option>
                <option value="rule">仅使用本地规则提取（不调用大模型）</option>
              </select>
            </div>

            {/* Base URL */}
            <div>
              <label className="mb-1 block text-xs font-medium text-[#1E293B]" htmlFor="web-llm-base">
                接口地址 Base URL
              </label>
              <input
                id="web-llm-base"
                type="text"
                value={apiBase}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setApiBase(e.target.value)}
                placeholder="https://your-relay.com/v1"
                className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
              />
              <p className="mt-1 text-[11px] text-[#64748B]">
                支持根域名或 /v1 地址，测试/同步与拉取模型时会自动补全路径
              </p>
            </div>

            {/* API Key */}
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-[#1E293B]" htmlFor="web-llm-key">
                  API Key
                </label>
                {hasApiKey && !clearApiKey ? (
                  <button
                    type="button"
                    onClick={() => {
                      setClearApiKey(true);
                      setApiKeyInput('');
                      if (activeCustomSite) {
                        setCustomSites((prev: CustomSiteState[]) =>
                          prev.map((s) =>
                            s.id === activeCustomSite.id
                              ? { ...s, clearApiKey: true, pendingApiKey: '' }
                              : s,
                          ),
                        );
                      }
                    }}
                    className="cursor-pointer text-[11px] text-[#DC2626] hover:underline"
                  >
                    清空已存密钥
                  </button>
                ) : clearApiKey ? (
                  <button
                    type="button"
                    onClick={() => {
                      setClearApiKey(false);
                      if (activeCustomSite) {
                        setCustomSites((prev: CustomSiteState[]) =>
                          prev.map((s) =>
                            s.id === activeCustomSite.id ? { ...s, clearApiKey: false } : s,
                          ),
                        );
                      }
                    }}
                    className="cursor-pointer text-[11px] text-[#2563EB] hover:underline"
                  >
                    撤销清空
                  </button>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  id="web-llm-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKeyInput}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                    const val = e.target.value;
                    setApiKeyInput(val);
                    if (val.trim()) setClearApiKey(false);
                    if (activeCustomSite) {
                      setCustomSites((prev: CustomSiteState[]) =>
                        prev.map((s) =>
                          s.id === activeCustomSite.id
                            ? {
                                ...s,
                                pendingApiKey: val.trim(),
                                clearApiKey: val.trim() ? false : s.clearApiKey,
                              }
                            : s,
                        ),
                      );
                    }
                  }}
                  placeholder={
                    hasApiKey
                      ? '留空则保留当前已保存的密钥；输入新值可覆盖'
                      : 'sk-...'
                  }
                  autoComplete="off"
                  className="flex-1 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                />
                <button
                  type="button"
                  aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                  onClick={() => setShowKey((v: boolean) => !v)}
                  className="cursor-pointer rounded-md border border-[#E2E8F0] bg-white p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B]"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <p className="mt-1 text-[11px] text-[#64748B]">
                {clearApiKey
                  ? '将在点击保存后清空当前站点的 API Key。'
                  : hasApiKey
                    ? `当前已保存：${apiKeyMasked}（页面不会明文回显完整密钥）`
                    : '尚未保存该站点的 API Key。'}
              </p>
            </div>

            {/* Model + Fetch Models */}
            <div>
              <label className="mb-1 block text-xs font-medium text-[#1E293B]" htmlFor="web-llm-model">
                模型名称（Model）
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="web-llm-model"
                  type="text"
                  value={model}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setModel(e.target.value)}
                  placeholder="例如 gpt-4o-mini、deepseek-chat、claude-sonnet-4-20250514"
                  className="flex-1 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
                />
                <button
                  type="button"
                  onClick={() => void handleFetchModels()}
                  disabled={busy}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1E293B] transition hover:bg-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {fetchingModels ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5 text-[#2563EB]" />
                  )}
                  <span>{fetchingModels ? '拉取中...' : '拉取模型'}</span>
                </button>
              </div>

              {showModelsPanel && fetchedModels.length > 0 ? (
                <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                  <div className="mb-2 flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
                      <input
                        type="text"
                        value={modelFilter}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setModelFilter(e.target.value)}
                        placeholder={`搜索已拉取的 ${fetchedModels.length} 个模型...`}
                        className="w-full rounded-md border border-[#E2E8F0] bg-white py-1 pr-2.5 pl-8 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowModelsPanel(false)}
                      className="cursor-pointer rounded border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] text-[#64748B] hover:text-[#1E293B]"
                    >
                      收起
                    </button>
                  </div>
                  <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
                    {filteredModels.length === 0 ? (
                      <span className="text-[11px] text-[#64748B]">无匹配模型</span>
                    ) : (
                      filteredModels.slice(0, 120).map((m: string) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setModel(m)}
                          className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] transition ${
                            model === m
                              ? 'border-[#2563EB] bg-[#EFF6FF] font-semibold text-[#2563EB]'
                              : 'border-[#E2E8F0] bg-white text-[#334155] hover:border-[#BFDBFE] hover:text-[#2563EB]'
                          }`}
                        >
                          {m}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {MODEL_SUGGESTIONS.map((m: string) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setModel(m)}
                      className={`cursor-pointer rounded border px-1.5 py-0.5 text-[11px] transition ${
                        model === m
                          ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]'
                          : 'border-[#E2E8F0] bg-white text-[#64748B] hover:text-[#1E293B]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Timeout */}
            <div>
              <label className="mb-1 block text-xs font-medium text-[#1E293B]" htmlFor="web-llm-timeout">
                请求超时（秒，5 - 180）
              </label>
              <input
                id="web-llm-timeout"
                type="number"
                min={5}
                max={180}
                value={timeoutSec}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                  const n = Number(e.target.value || 45);
                  setTimeoutSec(Number.isFinite(n) ? Math.max(5, Math.min(180, n)) : 45);
                }}
                className="w-32 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
              />
            </div>

            {/* Safety Hint */}
            <div className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[11px] leading-relaxed text-[#64748B]">
              安全提示：本地运行同步时始终优先使用本机 <code className="font-mono text-[#334155]">config.json</code> 或环境变量；若均未配置，则回退使用此处保存的配置。
              {updatedAt ? ` 最近更新：${updatedAt.slice(0, 19).replace('T', ' ')}` : ''}
            </div>

            {/* Feedback Banner */}
            {notice ? (
              <div
                className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                  notice.ok
                    ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]'
                    : 'border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]'
                }`}
              >
                {notice.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : null}
                <span className="break-all">{notice.text}</span>
              </div>
            ) : null}

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-3">
              <button
                type="button"
                onClick={() => void handleTest()}
                disabled={busy}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#1E293B] transition hover:bg-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {testing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5 text-[#2563EB]" />
                )}
                <span>{testing ? '测试中...' : '测试连接'}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  className="cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={busy}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#2563EB] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  <span>{saving ? '保存中...' : '保存设置'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
