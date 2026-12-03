import React, { useEffect, useState } from 'react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import { CheckCircle2, Eye, EyeOff, Loader2, PlugZap, X } from 'lucide-react';
import type { LlmConfigDto, LlmProvider, TestLlmConfigResponse } from '@shared/api.interface';
import { radarApi } from '@/api';

interface LlmSettingsModalProps {
  onClose: () => void;
}

interface PresetOption {
  id: string;
  label: string;
  apiBase: string;
  model: string;
  placeholder?: string;
}

const LLM_PRESETS: readonly PresetOption[] = [
  {
    id: 'relay',
    label: '自定义中转站',
    apiBase: '',
    model: 'gpt-4o-mini',
    placeholder: 'https://your-relay.com/v1',
  },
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

export default function LlmSettingsModal({ onClose }: LlmSettingsModalProps) {
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [testing, setTesting] = useState<boolean>(false);

  const [provider, setProvider] = useState<LlmProvider>('auto');
  const [apiBase, setApiBase] = useState<string>('');
  const [basePlaceholder, setBasePlaceholder] = useState<string>('https://your-relay.com/v1');
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [showKey, setShowKey] = useState<boolean>(false);
  const [hasApiKey, setHasApiKey] = useState<boolean>(false);
  const [apiKeyMasked, setApiKeyMasked] = useState<string>('');
  const [clearApiKey, setClearApiKey] = useState<boolean>(false);
  const [model, setModel] = useState<string>('');
  const [timeoutSec, setTimeoutSec] = useState<number>(45);
  const [updatedAt, setUpdatedAt] = useState<string>('');

  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let mounted = true;
    radarApi
      .fetchLlmConfig()
      .then((cfg: LlmConfigDto) => {
        if (!mounted) return;
        setProvider(cfg.provider);
        setApiBase(cfg.apiBase);
        setModel(cfg.model);
        setTimeoutSec(cfg.timeoutSec || 45);
        setHasApiKey(cfg.hasApiKey);
        setApiKeyMasked(cfg.apiKeyMasked);
        setUpdatedAt(cfg.updatedAt);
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
      if (e.key === 'Escape' && !saving && !testing) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving, testing]);

  const handleApplyPreset = (preset: PresetOption) => {
    setProvider('auto');
    setApiBase(preset.apiBase);
    if (preset.placeholder) {
      setBasePlaceholder(preset.placeholder);
    }
    setModel(preset.model);
    setNotice(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setNotice(null);
    try {
      const res: TestLlmConfigResponse = await radarApi.testLlmConfig({
        apiBase: apiBase.trim(),
        apiKey: apiKeyInput.trim() || undefined,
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
      const saved: LlmConfigDto = await radarApi.updateLlmConfig({
        provider,
        apiBase: cleanBase,
        apiKey: incomingKey || undefined,
        clearApiKey: clearApiKey && !incomingKey,
        model: model.trim(),
        timeoutSec,
      });
      setHasApiKey(saved.hasApiKey);
      setApiKeyMasked(saved.apiKeyMasked);
      setApiKeyInput('');
      setClearApiKey(false);
      setUpdatedAt(saved.updatedAt);
      setNotice({ ok: true, text: '已保存云端模型设置' });
    } catch (err: unknown) {
      logger.error('保存模型配置失败', err);
      setNotice({ ok: false, text: extractApiError(err, '保存失败，请检查输入格式') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="web-llm-modal-title"
      onClick={() => {
        if (!saving && !testing) onClose();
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
              支持任意 OpenAI Chat Completions 兼容中转站与主流厂商 API
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭模型设置"
            onClick={onClose}
            disabled={saving || testing}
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
            {/* Presets */}
            <div>
              <div className="mb-1.5 text-xs font-medium text-[#1E293B]">
                常用接口预设（点击快速填充地址与模型）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {LLM_PRESETS.map((preset: PresetOption) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className="cursor-pointer rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-xs text-[#334155] transition hover:border-[#BFDBFE] hover:bg-[#EFF6FF] hover:text-[#2563EB]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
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
                placeholder={basePlaceholder}
                className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
              />
              <p className="mt-1 text-[11px] text-[#64748B]">
                支持根域名或 /v1 地址，后端请求时会自动补全 /v1/chat/completions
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
                    }}
                    className="cursor-pointer text-[11px] text-[#DC2626] hover:underline"
                  >
                    清空已存密钥
                  </button>
                ) : clearApiKey ? (
                  <button
                    type="button"
                    onClick={() => setClearApiKey(false)}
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
                    setApiKeyInput(e.target.value);
                    if (e.target.value.trim()) setClearApiKey(false);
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
                  ? '将在点击保存后清空已保存的 API Key。'
                  : hasApiKey
                    ? `当前已保存：${apiKeyMasked}（页面不会明文回显完整密钥）`
                    : '尚未在云端保存 API Key。'}
              </p>
            </div>

            {/* Model */}
            <div>
              <label className="mb-1 block text-xs font-medium text-[#1E293B]" htmlFor="web-llm-model">
                模型名称（Model）
              </label>
              <input
                id="web-llm-model"
                type="text"
                value={model}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setModel(e.target.value)}
                placeholder="例如 gpt-4o-mini、deepseek-chat、claude-sonnet-4-20250514"
                className="w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB] focus:bg-white"
              />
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
              安全提示：本地运行同步时始终优先使用本机 <code className="font-mono text-[#334155]">config.json</code> 或环境变量；若均未配置，则回退使用此处保存的配置（适合个人自托管环境）。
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
                disabled={testing || saving}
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
                  disabled={saving || testing}
                  className="cursor-pointer rounded-md border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1E293B] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving || testing}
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
