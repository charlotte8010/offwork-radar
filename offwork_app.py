"""Modern Minimal Swiss Desktop Launcher (local HTTP server + Edge --app window, zero emoji)."""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time
import urllib.request
from typing import Any
import webbrowser

from analyzer import (
    LLM_PROVIDERS,
    fetch_llm_models,
    mask_api_key,
    resolve_openai_compatible_config,
    test_llm_connection,
)
from lark_client import BASE_DIR, load_config, no_window_kwargs, save_config
from run_pipeline import load_state, run_pipeline


PROGRESS_FILE = BASE_DIR / ".gui_progress.json"
EDGE_PROFILE_DIR = BASE_DIR / ".edge_app_profile"
ICO_FILE = BASE_DIR / "app.ico"

EMOJI_PATTERN = re.compile(
    "["
    "\U0001F300-\U0001F5FF"
    "\U0001F600-\U0001F64F"
    "\U0001F680-\U0001F6FF"
    "\U0001F700-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0000FE00-\U0000FE0F"
    "]+",
    flags=re.UNICODE,
)


HTML_UI = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>下班归档</title>
  <link rel="icon" href="/favicon.ico" />
  <style>
    :root {
      --bg: #F8FAFC;
      --surface: #FFFFFF;
      --muted: #F1F5F9;
      --border: #E2E8F0;
      --text: #0F172A;
      --sub: #64748B;
      --primary: #2563EB;
      --primary-hover: #1D4ED8;
      --primary-soft: #EFF6FF;
      --primary-border: #BFDBFE;
      --success: #059669;
      --success-soft: #ECFDF5;
      --warning: #D97706;
      --warning-soft: #FFFBEB;
      --danger: #DC2626;
      --danger-hover: #B91C1C;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      max-width: 520px;
      margin: 0 auto;
      padding: 20px 20px 26px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
    }
    .header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .icon-btn {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      padding: 4px 10px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .icon-btn:hover {
      background: var(--muted);
      border-color: #CBD5E1;
    }
    .title-group {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .badge {
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      background: var(--primary-soft);
      color: var(--primary);
      border: 1px solid var(--primary-border);
    }
    .last-run {
      font-size: 12px;
      color: var(--sub);
      font-variant-numeric: tabular-nums;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .card-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .muted-text {
      color: var(--sub);
      font-size: 12px;
    }
    .link-btn {
      border: none;
      background: transparent;
      color: var(--primary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      padding: 2px 4px;
      border-radius: 4px;
      white-space: nowrap;
    }
    .link-btn:hover { background: var(--primary-soft); }
    .groups-box {
      display: none;
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
      max-height: 150px;
      overflow-y: auto;
      gap: 6px;
      flex-wrap: wrap;
    }
    .groups-box.open { display: flex; }
    .group-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 5px;
      background: var(--bg);
      border: 1px solid var(--border);
      font-size: 11px;
      color: var(--text);
    }
    .group-reason {
      color: var(--sub);
    }
    .field-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
    }
    .field-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
    }
    .field-hint {
      font-size: 11px;
      color: var(--sub);
    }
    textarea {
      width: 100%;
      min-height: 88px;
      resize: vertical;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg);
      color: var(--text);
      padding: 9px 11px;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.5;
      outline: none;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    textarea:focus {
      border-color: var(--primary);
      background: var(--surface);
    }
    .segmented {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      background: var(--muted);
      padding: 4px;
      border-radius: 9px;
      border: 1px solid var(--border);
    }
    .seg-btn {
      border: none;
      background: transparent;
      color: var(--sub);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      padding: 7px 6px;
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .seg-btn:hover { color: var(--text); }
    .seg-btn.active {
      background: var(--surface);
      color: var(--primary);
      font-weight: 600;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
    }
    .primary-btn {
      width: 100%;
      border: none;
      border-radius: 9px;
      background: var(--primary);
      color: #FFFFFF;
      font-family: inherit;
      font-size: 14px;
      font-weight: 600;
      padding: 11px 16px;
      cursor: pointer;
      transition: background 0.15s ease, opacity 0.15s ease;
    }
    .primary-btn:hover:not(:disabled) { background: var(--primary-hover); }
    .primary-btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .progress-wrap {
      width: 100%;
      height: 6px;
      border-radius: 999px;
      background: var(--muted);
      overflow: hidden;
      margin: 8px 0 6px;
    }
    .progress-bar {
      height: 100%;
      width: 0%;
      background: var(--primary);
      border-radius: 999px;
      transition: width 0.25s ease;
    }
    .step-text {
      font-size: 12px;
      font-weight: 500;
      color: var(--text);
    }
    .step-ok { color: var(--success); }
    .step-err { color: var(--danger); }
    .step-warn { color: var(--warning); }
    .detail-text {
      font-size: 12px;
      color: var(--sub);
      margin-top: 2px;
    }
    .footer-actions {
      display: none;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
    }
    .footer-actions.open { display: flex; }
    .secondary-btn {
      flex: 1;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      color: var(--text);
      font-family: inherit;
      font-size: 13px;
      font-weight: 500;
      padding: 9px 14px;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .secondary-btn:hover {
      background: var(--muted);
      border-color: #CBD5E1;
    }
    .danger-btn {
      border: none;
      border-radius: 8px;
      background: var(--danger);
      color: #FFFFFF;
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 9px 16px;
      cursor: pointer;
      white-space: nowrap;
    }
    .danger-btn:hover { background: var(--danger-hover); }
    .llm-pill {
      display: inline-block;
      margin-top: 6px;
      font-size: 11px;
      color: var(--sub);
    }
    .modal-backdrop {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.45);
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 50;
    }
    .modal-backdrop.open { display: flex; }
    .modal-card {
      width: 100%;
      max-width: 470px;
      max-height: 92vh;
      overflow-y: auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
      box-shadow: 0 20px 25px -5px rgba(15, 23, 42, 0.15);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .modal-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
      padding-bottom: 8px;
    }
    .modal-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
    }
    .preset-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .preset-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      border-radius: 6px;
      font-size: 11px;
    }
    .preset-chip.active {
      border-color: var(--primary);
      background: var(--primary-soft);
      color: var(--primary);
      font-weight: 600;
    }
    .preset-btn {
      border: none;
      background: transparent;
      color: inherit;
      font-family: inherit;
      font-size: 11px;
      font-weight: inherit;
      padding: 4px 8px;
      cursor: pointer;
    }
    .chip-del {
      border: none;
      background: transparent;
      color: var(--sub);
      font-size: 11px;
      line-height: 1;
      padding: 3px 6px 3px 0;
      cursor: pointer;
    }
    .chip-del:hover { color: var(--danger); }
    .preset-add-btn {
      border: 1px dashed var(--primary-border);
      background: var(--primary-soft);
      color: var(--primary);
      font-family: inherit;
      font-size: 11px;
      font-weight: 500;
      padding: 4px 9px;
      border-radius: 6px;
      cursor: pointer;
    }
    .preset-add-btn:hover { background: #DBEAFE; }
    .sub-card {
      display: none;
      margin-top: 6px;
      padding: 10px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg);
      flex-direction: column;
      gap: 7px;
    }
    .sub-card.open { display: flex; }
    .sub-card-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .models-panel {
      display: none;
      margin-top: 6px;
      padding: 8px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg);
      flex-direction: column;
      gap: 6px;
    }
    .models-panel.open { display: flex; }
    .models-list {
      max-height: 120px;
      overflow-y: auto;
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .model-chip {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-family: inherit;
      font-size: 11px;
      padding: 3px 7px;
      border-radius: 5px;
      cursor: pointer;
    }
    .model-chip:hover {
      border-color: var(--primary-border);
      color: var(--primary);
    }
    .model-chip.active {
      border-color: var(--primary);
      background: var(--primary-soft);
      color: var(--primary);
      font-weight: 600;
    }
    .form-group {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .form-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--text);
    }
    .form-hint {
      font-size: 11px;
      color: var(--sub);
    }
    .form-input, .form-select {
      width: 100%;
      border: 1px solid var(--border);
      border-radius: 7px;
      background: var(--bg);
      color: var(--text);
      padding: 7px 10px;
      font-family: inherit;
      font-size: 12px;
      outline: none;
    }
    .form-input:focus, .form-select:focus {
      border-color: var(--primary);
      background: var(--surface);
    }
    .input-row {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .mini-btn {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--sub);
      font-family: inherit;
      font-size: 11px;
      padding: 6px 9px;
      border-radius: 7px;
      cursor: pointer;
      white-space: nowrap;
    }
    .mini-btn:hover { color: var(--text); background: var(--muted); }
    .notice-box {
      display: none;
      padding: 8px 10px;
      border-radius: 7px;
      font-size: 12px;
      line-height: 1.45;
      word-break: break-word;
    }
    .notice-box.open { display: block; }
    .notice-box.ok { background: var(--success-soft); color: var(--success); border: 1px solid #A7F3D0; }
    .notice-box.err { background: #FEF2F2; color: var(--danger); border: 1px solid #FECACA; }
    .modal-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 6px;
      border-top: 1px solid var(--border);
    }
    .modal-actions-right {
      display: flex;
      gap: 8px;
    }
    .btn-save {
      border: none;
      border-radius: 7px;
      background: var(--primary);
      color: #FFFFFF;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      padding: 7px 14px;
      cursor: pointer;
    }
    .btn-save:hover:not(:disabled) { background: var(--primary-hover); }
    .btn-save:disabled, .mini-btn:disabled { opacity: 0.6; cursor: not-allowed; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="header">
      <div class="title-group">
        <h1 class="title">下班归档</h1>
        <span id="catchup-badge" class="badge" style="display:none;">早安补跑</span>
      </div>
      <div class="header-right">
        <span id="last-run" class="last-run">上次归档：读取中</span>
        <button type="button" class="icon-btn" onclick="openLlmModal()">模型设置</button>
      </div>
    </header>

    <section class="card">
      <div class="card-row">
        <span id="groups-summary" class="muted-text">已自动识别核心群：0 个</span>
        <button id="toggle-groups" type="button" class="link-btn" onclick="toggleGroups()">展开明细</button>
      </div>
      <div id="llm-summary" class="llm-pill">当前模型通道：读取中</div>
      <div id="groups-box" class="groups-box"></div>
    </section>

    <section class="card">
      <div class="field-head">
        <span class="field-label">明日早会补充</span>
        <span class="field-hint">选填 · 将置顶到早会区（Ctrl+Enter 开始）</span>
      </div>
      <textarea id="standup-note" placeholder="顺手记一句明天早会要同步的事项，可留空直接点下方归档"></textarea>
    </section>

    <div class="segmented" role="group" aria-label="完成后电源操作">
      <button type="button" class="seg-btn active" data-mode="keep" onclick="setPowerMode('keep')">保留桌面</button>
      <button type="button" class="seg-btn" data-mode="shutdown" onclick="setPowerMode('shutdown')">15 秒后关机</button>
      <button type="button" class="seg-btn" data-mode="sleep" onclick="setPowerMode('sleep')">自动休眠</button>
    </div>

    <button id="run-btn" type="button" class="primary-btn" onclick="startRun()">开始下班归档</button>

    <section class="card">
      <div id="step-text" class="step-text">待命中：未下班不会自动运行</div>
      <div class="progress-wrap">
        <div id="progress-bar" class="progress-bar"></div>
      </div>
      <div id="detail-text" class="detail-text">增量扫描私聊、核心群、@我及文档评论，实时写入云端看板。</div>
    </section>

    <div id="footer-actions" class="footer-actions">
      <button id="open-board-btn" type="button" class="secondary-btn" onclick="openBoard()">打开云端早会与待办看板</button>
      <button id="cancel-power-btn" type="button" class="danger-btn" style="display:none;" onclick="cancelPower()">取消关机</button>
    </div>
  </div>

  <div id="llm-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="llm-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="llm-modal-title" class="modal-title">模型与中转站设置（写入本地 config.json）</h2>
        <button type="button" class="link-btn" onclick="closeLlmModal()">关闭</button>
      </div>

      <div class="form-group">
        <span class="form-label">站点列表（选择预设或点 + 自定义添加个人中转站）</span>
        <div id="site-list-row" class="preset-row"></div>
        <div id="custom-site-form" class="sub-card">
          <div class="field-head" style="margin-bottom:0;">
            <span class="form-label">新增自定义站点</span>
            <button type="button" class="link-btn" onclick="toggleAddSiteForm(false)">收起</button>
          </div>
          <div class="sub-card-grid">
            <input id="new-site-name" class="form-input" type="text" placeholder="站点名称，如 我的中转站" />
            <input id="new-site-model" class="form-input" type="text" placeholder="默认模型（选填）" />
          </div>
          <input id="new-site-base" class="form-input" type="text" placeholder="接口地址 Base URL，如 https://your-relay.com/v1" />
          <div class="input-row">
            <input id="new-site-key" class="form-input" type="password" placeholder="API Key（选填，也可添加后再填）" autocomplete="off" />
            <button type="button" class="btn-save" onclick="addCustomSite()">添加到列表</button>
          </div>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="llm-provider">调用优先级 / 模式</label>
        <select id="llm-provider" class="form-select">
          <option value="auto">自动（中转站/OpenAI 兼容优先，失败依次回退）</option>
          <option value="openai_compatible">仅使用中转站 / OpenAI 兼容 API</option>
          <option value="claude_cli">仅使用本地 claude CLI</option>
          <option value="rule">仅使用本地规则提取（不调用大模型）</option>
        </select>
      </div>

      <div class="form-group">
        <label class="form-label" for="llm-api-base">接口地址 Base URL</label>
        <input id="llm-api-base" class="form-input" type="text" placeholder="例如 https://your-relay.com/v1" />
        <span class="form-hint">支持填写根域名或 /v1 地址，请求时会自动补全 /v1/chat/completions</span>
      </div>

      <div class="form-group">
        <label class="form-label" for="llm-api-key">API Key（仅保存在本机 config.json）</label>
        <div class="input-row">
          <input id="llm-api-key" class="form-input" type="password" placeholder="输入新的 API Key；留空则保留已保存密钥" autocomplete="off" />
          <button id="toggle-key-btn" type="button" class="mini-btn" onclick="toggleKeyVisible()">显示</button>
          <button id="clear-key-btn" type="button" class="mini-btn" style="display:none;" onclick="markClearKey()">清空已存</button>
        </div>
        <span id="llm-key-status" class="form-hint">读取中...</span>
      </div>

      <div class="form-group">
        <label class="form-label" for="llm-model">模型名称（Model）</label>
        <div class="input-row">
          <input id="llm-model" class="form-input" type="text" list="llm-model-list" placeholder="例如 gpt-4o-mini、deepseek-chat、claude-sonnet-4-20250514" />
          <button id="fetch-models-btn" type="button" class="mini-btn" onclick="fetchLlmModels()">拉取模型</button>
        </div>
        <div id="fetched-models-panel" class="models-panel">
          <div class="input-row">
            <input id="model-filter-input" class="form-input" type="text" placeholder="输入关键词筛选已拉取模型，点击下方即可选用" oninput="renderFetchedModels()" />
            <button type="button" class="mini-btn" onclick="closeModelsPanel()">收起</button>
          </div>
          <div id="fetched-models-list" class="models-list"></div>
        </div>
        <datalist id="llm-model-list">
          <option value="deepseek-chat"></option>
          <option value="gpt-4o-mini"></option>
          <option value="gpt-4.1-mini"></option>
          <option value="claude-sonnet-4-20250514"></option>
          <option value="claude-3-5-haiku-20241022"></option>
          <option value="Qwen/Qwen2.5-72B-Instruct"></option>
          <option value="qwen-plus"></option>
        </datalist>
      </div>

      <div class="form-group">
        <label class="form-label" for="llm-timeout">请求超时（秒，5-180）</label>
        <input id="llm-timeout" class="form-input" type="number" min="5" max="180" value="45" />
      </div>

      <div id="llm-notice" class="notice-box"></div>

      <div class="modal-actions">
        <button id="test-llm-btn" type="button" class="mini-btn" onclick="testLlmSettings()">测试连接</button>
        <div class="modal-actions-right">
          <button type="button" class="mini-btn" onclick="closeLlmModal()">取消</button>
          <button id="save-llm-btn" type="button" class="btn-save" onclick="saveLlmSettings()">保存配置</button>
        </div>
      </div>
    </div>
  </div>

  <script>
    let powerMode = 'keep';
    let groupsOpen = false;
    let lastGroupsJson = '';

    function esc(s) {
      return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }

    function setPowerMode(mode) {
      powerMode = mode;
      document.querySelectorAll('.seg-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
      });
    }

    function toggleGroups() {
      groupsOpen = !groupsOpen;
      document.getElementById('groups-box').classList.toggle('open', groupsOpen);
      document.getElementById('toggle-groups').textContent = groupsOpen ? '收起' : '展开明细';
    }

    async function refreshState() {
      try {
        const res = await fetch('/api/state');
        if (!res.ok) return;
        const data = await res.json();

        document.getElementById('catchup-badge').style.display = data.catchup ? 'inline-block' : 'none';
        document.getElementById('last-run').textContent = '上次归档：' + (data.last_run_display || '暂无');
        if (data.llm_summary) {
          document.getElementById('llm-summary').textContent = '模型通道：' + data.llm_summary;
        }

        const groups = data.core_groups || [];
        document.getElementById('groups-summary').textContent = '已自动识别核心群：' + groups.length + ' 个';
        const gJson = JSON.stringify(groups);
        if (gJson !== lastGroupsJson) {
          lastGroupsJson = gJson;
          document.getElementById('groups-box').innerHTML = groups.length
            ? groups.map(g => '<span class="group-pill"><span>' + esc(g.name) + '</span><span class="group-reason">' + esc(g.reason) + '</span></span>').join('')
            : '<span class="muted-text">首次点击归档后将自动发现核心群。</span>';
        }

        const runBtn = document.getElementById('run-btn');
        runBtn.disabled = !!data.running;
        runBtn.textContent = data.running ? '正在归档...' : (data.done_once ? '重新下班归档' : '开始下班归档');

        const bar = document.getElementById('progress-bar');
        bar.style.width = Math.max(0, Math.min(100, data.pct || 0)) + '%';

        const stepEl = document.getElementById('step-text');
        stepEl.className = 'step-text';
        if (data.countdown_sec > 0) {
          stepEl.classList.add('step-warn');
          stepEl.textContent = '归档完成，系统将在 ' + data.countdown_sec + ' 秒后自动关机';
        } else if (data.error) {
          stepEl.classList.add('step-err');
          stepEl.textContent = data.step || '归档异常';
        } else if (data.done_once && !data.running) {
          stepEl.classList.add('step-ok');
          stepEl.textContent = data.step || '下班归档完成，已云端同步至早会与待办看板';
        } else {
          stepEl.textContent = data.step || '待命中：未下班不会自动运行';
        }

        if (data.detail) {
          document.getElementById('detail-text').textContent = data.detail;
        }

        const footer = document.getElementById('footer-actions');
        const hasBoard = !!data.feishu_app_url;
        const hasCancel = data.countdown_sec > 0;
        footer.classList.toggle('open', hasBoard || hasCancel);
        document.getElementById('open-board-btn').style.display = hasBoard ? 'block' : 'none';
        document.getElementById('cancel-power-btn').style.display = hasCancel ? 'block' : 'none';
      } catch (e) {}
    }

    async function startRun() {
      const noteEl = document.getElementById('standup-note');
      const note = noteEl.value.trim();
      document.getElementById('run-btn').disabled = true;
      document.getElementById('run-btn').textContent = '正在归档...';
      try {
        const res = await fetch('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ standupNote: note, powerMode: powerMode })
        });
        if (res.ok) {
          noteEl.value = '';
        }
      } catch (e) {}
      await refreshState();
    }

    async function openBoard() {
      await fetch('/api/open-board', { method: 'POST' });
    }

    async function cancelPower() {
      await fetch('/api/cancel-power', { method: 'POST' });
      await refreshState();
    }

    const BUILTIN_SITES = [
      { id: 'deepseek', name: 'DeepSeek', apiBase: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
      { id: 'openai', name: 'OpenAI 官方', apiBase: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      { id: 'openrouter', name: 'OpenRouter', apiBase: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
      { id: 'siliconflow', name: '硅基流动', apiBase: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-72B-Instruct' },
      { id: 'qwen', name: '通义千问', apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' }
    ];

    let llmCustomSites = [];
    let llmActiveSiteId = '';
    let llmClearRequested = false;
    let llmHasSavedKey = false;
    let llmMaskedKey = '';
    let llmEnvSource = '';
    let llmFetchedModels = [];

    function showLlmNotice(ok, text) {
      const box = document.getElementById('llm-notice');
      box.textContent = text || '';
      box.className = 'notice-box open ' + (ok ? 'ok' : 'err');
    }

    function clearLlmNotice() {
      const box = document.getElementById('llm-notice');
      box.className = 'notice-box';
      box.textContent = '';
    }

    function getActiveCustomSite() {
      return llmCustomSites.find(s => s.id === llmActiveSiteId) || null;
    }

    function renderSiteList() {
      const container = document.getElementById('site-list-row');
      let html = '';
      BUILTIN_SITES.forEach(s => {
        const cls = llmActiveSiteId === s.id ? 'preset-chip active' : 'preset-chip';
        html += '<span class="' + cls + '"><button type="button" class="preset-btn" onclick="selectBuiltinSite(\'' + esc(s.id) + '\')">' + esc(s.name) + '</button></span>';
      });
      llmCustomSites.forEach(s => {
        const cls = llmActiveSiteId === s.id ? 'preset-chip active' : 'preset-chip';
        html += '<span class="' + cls + '">'
          + '<button type="button" class="preset-btn" onclick="selectCustomSite(\'' + esc(s.id) + '\')">' + esc(s.name) + '</button>'
          + '<button type="button" class="chip-del" title="删除站点" onclick="deleteCustomSite(\'' + esc(s.id) + '\')">x</button>'
          + '</span>';
      });
      html += '<button type="button" class="preset-add-btn" onclick="toggleAddSiteForm()">+ 自定义</button>';
      container.innerHTML = html;
    }

    function toggleAddSiteForm(forceOpen) {
      const el = document.getElementById('custom-site-form');
      const open = typeof forceOpen === 'boolean' ? forceOpen : !el.classList.contains('open');
      el.classList.toggle('open', open);
    }

    function selectBuiltinSite(id) {
      const site = BUILTIN_SITES.find(s => s.id === id);
      if (!site) return;
      llmActiveSiteId = site.id;
      document.getElementById('llm-provider').value = 'auto';
      document.getElementById('llm-api-base').value = site.apiBase;
      document.getElementById('llm-model').value = site.model;
      llmFetchedModels = [];
      closeModelsPanel();
      renderSiteList();
      clearLlmNotice();
    }

    function selectCustomSite(id) {
      const site = llmCustomSites.find(s => s.id === id);
      if (!site) return;
      llmActiveSiteId = site.id;
      llmClearRequested = false;
      document.getElementById('llm-provider').value = 'auto';
      document.getElementById('llm-api-base').value = site.api_base || '';
      document.getElementById('llm-model').value = site.model || '';
      document.getElementById('llm-api-key').value = '';
      llmHasSavedKey = !!site.has_api_key;
      llmMaskedKey = site.api_key_masked || '';
      llmFetchedModels = [];
      closeModelsPanel();
      renderSiteList();
      renderKeyStatus();
      clearLlmNotice();
    }

    function addCustomSite() {
      const name = document.getElementById('new-site-name').value.trim();
      const apiBase = document.getElementById('new-site-base').value.trim();
      const model = document.getElementById('new-site-model').value.trim();
      const apiKey = document.getElementById('new-site-key').value.trim();
      if (!name) {
        showLlmNotice(false, '请填写自定义站点名称');
        return;
      }
      if (!apiBase || !new RegExp('^https?://', 'i').test(apiBase)) {
        showLlmNotice(false, '自定义站点接口地址需以 http:// 或 https:// 开头');
        return;
      }
      const newSite = {
        id: 'site_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        name: name,
        api_base: apiBase,
        model: model,
        pending_api_key: apiKey,
        has_api_key: !!apiKey,
        api_key_masked: apiKey ? (apiKey.length <= 8 ? '****' : apiKey.slice(0, 4) + '...' + apiKey.slice(-4)) : '',
        clear_api_key: false
      };
      llmCustomSites.push(newSite);
      document.getElementById('new-site-name').value = '';
      document.getElementById('new-site-base').value = '';
      document.getElementById('new-site-model').value = '';
      document.getElementById('new-site-key').value = '';
      toggleAddSiteForm(false);
      selectCustomSite(newSite.id);
      if (apiKey) {
        document.getElementById('llm-api-key').value = apiKey;
      }
      showLlmNotice(true, '已添加站点「' + name + '」，可拉取模型并点击保存配置');
    }

    function deleteCustomSite(id) {
      llmCustomSites = llmCustomSites.filter(s => s.id !== id);
      if (llmActiveSiteId === id) {
        llmActiveSiteId = '';
      }
      renderSiteList();
      clearLlmNotice();
    }

    function renderKeyStatus() {
      const el = document.getElementById('llm-key-status');
      const clearBtn = document.getElementById('clear-key-btn');
      if (llmClearRequested) {
        el.textContent = '将在保存后清空当前已存 API Key';
        clearBtn.style.display = 'none';
      } else if (llmHasSavedKey) {
        el.textContent = '当前已保存在本地 config.json：' + llmMaskedKey + '（输入框留空则继续保留）';
        clearBtn.style.display = 'inline-block';
      } else if (llmEnvSource) {
        el.textContent = '本地 config.json 未配置，当前将使用环境变量（' + llmEnvSource + '）';
        clearBtn.style.display = 'none';
      } else {
        el.textContent = '尚未配置 API Key';
        clearBtn.style.display = 'none';
      }
    }

    function renderFetchedModels() {
      const panel = document.getElementById('fetched-models-panel');
      const listEl = document.getElementById('fetched-models-list');
      if (!llmFetchedModels.length) {
        panel.classList.remove('open');
        listEl.innerHTML = '';
        return;
      }
      panel.classList.add('open');
      const q = (document.getElementById('model-filter-input').value || '').trim().toLowerCase();
      const curModel = (document.getElementById('llm-model').value || '').trim();
      const matched = q ? llmFetchedModels.filter(m => m.toLowerCase().includes(q)) : llmFetchedModels;
      if (!matched.length) {
        listEl.innerHTML = '<span class="form-hint">没有匹配关键词的模型</span>';
        return;
      }
      listEl.innerHTML = matched.slice(0, 120).map(m => {
        const cls = curModel === m ? 'model-chip active' : 'model-chip';
        return '<button type="button" class="' + cls + '" onclick="pickFetchedModel(\'' + esc(m).replace(/'/g, '&#39;') + '\')">' + esc(m) + '</button>';
      }).join('');
    }

    function pickFetchedModel(modelId) {
      document.getElementById('llm-model').value = modelId;
      renderFetchedModels();
    }

    function closeModelsPanel() {
      document.getElementById('fetched-models-panel').classList.remove('open');
    }

    async function fetchLlmModels() {
      const btn = document.getElementById('fetch-models-btn');
      btn.disabled = true;
      btn.textContent = '拉取中...';
      clearLlmNotice();
      try {
        const activeCustom = getActiveCustomSite();
        const res = await fetch('/api/llm-config/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_base: document.getElementById('llm-api-base').value.trim(),
            api_key: document.getElementById('llm-api-key').value.trim(),
            site_id: activeCustom ? activeCustom.id : '',
            timeout_sec: Number(document.getElementById('llm-timeout').value || 45)
          })
        });
        const data = await res.json();
        llmFetchedModels = Array.isArray(data.models) ? data.models : [];
        document.getElementById('model-filter-input').value = '';
        renderFetchedModels();
        showLlmNotice(!!data.ok, data.message || (data.ok ? '拉取模型成功' : '拉取模型失败'));
      } catch (e) {
        showLlmNotice(false, '拉取模型请求失败：' + (e.message || e));
      } finally {
        btn.disabled = false;
        btn.textContent = '拉取模型';
      }
    }

    function toggleKeyVisible() {
      const inp = document.getElementById('llm-api-key');
      const btn = document.getElementById('toggle-key-btn');
      const nextType = inp.type === 'password' ? 'text' : 'password';
      inp.type = nextType;
      btn.textContent = nextType === 'text' ? '隐藏' : '显示';
    }

    function markClearKey() {
      llmClearRequested = true;
      const activeCustom = getActiveCustomSite();
      if (activeCustom) {
        activeCustom.clear_api_key = true;
        activeCustom.pending_api_key = '';
      }
      document.getElementById('llm-api-key').value = '';
      renderKeyStatus();
    }

    async function openLlmModal() {
      clearLlmNotice();
      toggleAddSiteForm(false);
      llmClearRequested = false;
      llmFetchedModels = [];
      closeModelsPanel();
      const keyInp = document.getElementById('llm-api-key');
      keyInp.value = '';
      keyInp.type = 'password';
      document.getElementById('toggle-key-btn').textContent = '显示';
      document.getElementById('llm-modal').classList.add('open');
      try {
        const res = await fetch('/api/llm-config');
        if (!res.ok) throw new Error('读取失败');
        const data = await res.json();
        document.getElementById('llm-provider').value = data.provider || 'auto';
        document.getElementById('llm-api-base').value = data.api_base || '';
        document.getElementById('llm-model').value = data.model || '';
        document.getElementById('llm-timeout').value = String(data.timeout_sec || 45);
        llmActiveSiteId = data.active_site_id || '';
        llmCustomSites = Array.isArray(data.custom_sites) ? data.custom_sites : [];
        llmHasSavedKey = !!data.has_api_key;
        llmMaskedKey = data.api_key_masked || '';
        llmEnvSource = data.env_key_source || '';
        renderSiteList();
        renderKeyStatus();
      } catch (e) {
        showLlmNotice(false, '读取配置失败：' + (e.message || e));
      }
    }

    function closeLlmModal() {
      document.getElementById('llm-modal').classList.remove('open');
    }

    async function testLlmSettings() {
      const btn = document.getElementById('test-llm-btn');
      btn.disabled = true;
      btn.textContent = '测试中...';
      clearLlmNotice();
      try {
        const activeCustom = getActiveCustomSite();
        const res = await fetch('/api/llm-config/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_base: document.getElementById('llm-api-base').value.trim(),
            api_key: document.getElementById('llm-api-key').value.trim(),
            site_id: activeCustom ? activeCustom.id : '',
            model: document.getElementById('llm-model').value.trim(),
            timeout_sec: Number(document.getElementById('llm-timeout').value || 45)
          })
        });
        const data = await res.json();
        showLlmNotice(!!data.ok, data.message || (data.ok ? '连接成功' : '连接失败'));
      } catch (e) {
        showLlmNotice(false, '请求测试接口失败：' + (e.message || e));
      } finally {
        btn.disabled = false;
        btn.textContent = '测试连接';
      }
    }

    async function saveLlmSettings() {
      const btn = document.getElementById('save-llm-btn');
      btn.disabled = true;
      btn.textContent = '保存中...';
      clearLlmNotice();
      try {
        const keyVal = document.getElementById('llm-api-key').value.trim();
        const curBase = document.getElementById('llm-api-base').value.trim();
        const curModel = document.getElementById('llm-model').value.trim();
        const sitesPayload = llmCustomSites.map(s => {
          const isCurrent = s.id === llmActiveSiteId;
          return {
            id: s.id,
            name: s.name,
            api_base: isCurrent ? curBase : (s.api_base || ''),
            model: isCurrent ? curModel : (s.model || ''),
            api_key: isCurrent ? (keyVal || s.pending_api_key || '') : (s.pending_api_key || ''),
            clear_api_key: isCurrent ? (llmClearRequested && !keyVal) : !!s.clear_api_key
          };
        });
        const res = await fetch('/api/llm-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: document.getElementById('llm-provider').value,
            api_base: curBase,
            api_key: keyVal,
            clear_api_key: llmClearRequested && !keyVal,
            model: curModel,
            timeout_sec: Number(document.getElementById('llm-timeout').value || 45),
            active_site_id: llmActiveSiteId,
            custom_sites: sitesPayload
          })
        });
        const data = await res.json();
        if (!res.ok) {
          showLlmNotice(false, data.error || '保存配置失败');
          return;
        }
        llmClearRequested = false;
        llmActiveSiteId = data.active_site_id || '';
        llmCustomSites = Array.isArray(data.custom_sites) ? data.custom_sites : [];
        llmHasSavedKey = !!data.has_api_key;
        llmMaskedKey = data.api_key_masked || '';
        llmEnvSource = data.env_key_source || '';
        document.getElementById('llm-api-key').value = '';
        renderSiteList();
        renderKeyStatus();
        showLlmNotice(true, '已保存到本地 config.json（' + (data.effective_summary || '生效中') + '）');
        await refreshState();
      } catch (e) {
        showLlmNotice(false, '保存失败：' + (e.message || e));
      } finally {
        btn.disabled = false;
        btn.textContent = '保存配置';
      }
    }

    document.getElementById('llm-modal').addEventListener('click', function (e) {
      if (e.target === this) closeLlmModal();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && document.getElementById('llm-modal').classList.contains('open')) {
        closeLlmModal();
      }
    });

    document.getElementById('standup-note').addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        startRun();
      }
    });

    window.addEventListener('beforeunload', function () {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/close');
      }
    });

    try {
      window.moveTo(
        Math.max(0, Math.round((screen.availWidth - window.outerWidth) / 2)),
        Math.max(0, Math.round((screen.availHeight - window.outerHeight) / 2))
      );
    } catch (e) {}

    refreshState();
    setInterval(refreshState, 400);
  </script>
</body>
</html>
"""


def _build_llm_summary(cfg: dict[str, Any]) -> str:
    llm_cfg = cfg.get("llm") if isinstance(cfg.get("llm"), dict) else {}
    provider = str(llm_cfg.get("provider") or "auto").strip() or "auto"
    if provider == "rule":
        return "纯规则提取"
    if provider == "claude_cli":
        return "claude CLI"
    resolved = resolve_openai_compatible_config(cfg)
    if resolved["api_key"]:
        model_label = resolved["model"] or "默认模型"
        return f"OpenAI 兼容 API · {model_label}"
    if provider == "openai_compatible":
        return "OpenAI 兼容 API（未配 Key）"
    return "自动探测（未配置 Key，回退 claude CLI / 规则）"


def _sanitize_custom_sites_raw(raw_sites: Any) -> list[dict[str, str]]:
    if not isinstance(raw_sites, list):
        return []
    seen: set[str] = set()
    result: list[dict[str, str]] = []
    for item in raw_sites:
        if not isinstance(item, dict):
            continue
        sid = str(item.get("id") or "").strip()[:64]
        name = str(item.get("name") or "").strip()[:48]
        api_base = str(item.get("api_base") or "").strip()[:300]
        if not sid or not name or not api_base or sid in seen:
            continue
        seen.add(sid)
        result.append(
            {
                "id": sid,
                "name": name,
                "api_base": api_base,
                "model": str(item.get("model") or "").strip()[:160],
                "api_key": str(item.get("api_key") or "").strip()[:300],
            }
        )
        if len(result) >= 30:
            break
    return result


def _find_site_api_key(llm_cfg: dict[str, Any], site_id: str) -> str:
    if not site_id:
        return ""
    for s in _sanitize_custom_sites_raw(llm_cfg.get("custom_sites")):
        if s["id"] == site_id:
            return s["api_key"]
    return ""


def _get_llm_config_payload(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg_data = cfg if cfg is not None else load_config()
    llm_cfg = cfg_data.get("llm") if isinstance(cfg_data.get("llm"), dict) else {}
    raw_provider = str(llm_cfg.get("provider") or "auto").strip() or "auto"
    if raw_provider == "env_api":
        raw_provider = "openai_compatible"
    if raw_provider not in LLM_PROVIDERS:
        raw_provider = "auto"

    raw_sites = _sanitize_custom_sites_raw(llm_cfg.get("custom_sites"))
    custom_sites_dto = [
        {
            "id": s["id"],
            "name": s["name"],
            "api_base": s["api_base"],
            "model": s["model"],
            "has_api_key": bool(s["api_key"]),
            "api_key_masked": mask_api_key(s["api_key"]),
        }
        for s in raw_sites
    ]

    local_key = str(llm_cfg.get("api_key") or "").strip()
    resolved = resolve_openai_compatible_config(cfg_data)
    env_source = resolved["key_source"] if str(resolved["key_source"]).startswith("env:") else ""
    try:
        timeout_sec = max(5, min(180, int(llm_cfg.get("timeout_sec") or 45)))
    except (TypeError, ValueError):
        timeout_sec = 45

    return {
        "provider": raw_provider,
        "api_base": str(llm_cfg.get("api_base") or "").strip(),
        "model": str(llm_cfg.get("model") or "").strip(),
        "timeout_sec": timeout_sec,
        "has_api_key": bool(local_key),
        "api_key_masked": mask_api_key(local_key),
        "env_key_source": env_source,
        "effective_summary": _build_llm_summary(cfg_data),
        "active_site_id": str(llm_cfg.get("active_site_id") or "").strip()[:64],
        "custom_sites": custom_sites_dto,
    }


class AppRuntimeState:
    """Thread-safe state shared between HTTP API and pipeline worker."""

    def __init__(self, catchup: bool = False) -> None:
        self.lock = threading.Lock()
        self.catchup = catchup
        self.running = False
        self.done_once = False
        self.pct = 0
        self.step = "待命中：未下班不会自动运行"
        self.detail = "增量扫描私聊、核心群、@我及文档评论，实时写入云端看板。"
        self.error = ""
        self.countdown_sec = 0
        self.countdown_cancelled = False
        self.should_exit = False
        self.last_heartbeat = time.monotonic()

    def snapshot(self) -> dict[str, Any]:
        cfg = load_config()
        state = load_state()

        if self.running and PROGRESS_FILE.exists():
            try:
                p = json.loads(PROGRESS_FILE.read_text(encoding="utf-8"))
                with self.lock:
                    self.pct = int(p.get("pct", self.pct))
                    if p.get("step"):
                        self.step = str(p["step"])
                    if p.get("detail"):
                        self.detail = str(p["detail"])
            except Exception:
                pass

        with self.lock:
            self.last_heartbeat = time.monotonic()
            return {
                "catchup": self.catchup,
                "running": self.running,
                "done_once": self.done_once,
                "pct": self.pct,
                "step": self.step,
                "detail": self.detail,
                "error": self.error,
                "countdown_sec": self.countdown_sec,
                "last_run_display": state.get("last_run_display", ""),
                "core_groups": state.get("core_groups", []),
                "feishu_app_url": cfg.get("outputs", {}).get("feishu_app_url", ""),
                "llm_summary": _build_llm_summary(cfg),
            }

    def start(self, standup_note: str, power_mode: str) -> bool:
        with self.lock:
            if self.running:
                return False
            self.running = True
            self.pct = 5
            self.step = "正在启动归档流水线..."
            self.detail = "请稍候，完成后将自动同步至云端看板。"
            self.error = ""
            self.countdown_sec = 0
            self.countdown_cancelled = False

        if PROGRESS_FILE.exists():
            try:
                PROGRESS_FILE.unlink()
            except Exception:
                pass

        t = threading.Thread(target=self._worker, args=(standup_note, power_mode), daemon=True)
        t.start()
        return True

    def _worker(self, standup_note: str, power_mode: str) -> None:
        try:
            res = run_pipeline(
                standup_note=standup_note,
                catchup=self.catchup,
                progress_json=str(PROGRESS_FILE),
            )
            st_cnt = int(res.get("standup_count", 0))
            td_cnt = int(res.get("todos_count", 0))
            with self.lock:
                self.running = False
                self.done_once = True
                self.pct = 100
                self.step = "下班归档完成，已云端同步至早会与待办看板"
                self.detail = f"早会 {st_cnt} 条 | 待办 {td_cnt} 项 | 手机飞书私聊回执已发送"

            if power_mode == "shutdown":
                self._run_shutdown_countdown()
            elif power_mode == "sleep":
                time.sleep(1.5)
                subprocess.Popen(
                    ["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"],
                    shell=False,
                    **no_window_kwargs(),
                )
        except Exception as exc:
            with self.lock:
                self.running = False
                self.pct = 100
                self.error = str(exc)
                self.step = f"归档异常：{exc}"

    def _run_shutdown_countdown(self) -> None:
        with self.lock:
            self.countdown_sec = 15
            self.countdown_cancelled = False
        while True:
            time.sleep(1)
            with self.lock:
                if self.countdown_cancelled:
                    self.countdown_sec = 0
                    self.step = "已取消自动关机，归档结果已保留"
                    return
                self.countdown_sec -= 1
                if self.countdown_sec <= 0:
                    self.countdown_sec = 0
                    break
        subprocess.Popen(["shutdown", "/s", "/t", "1"], shell=False, **no_window_kwargs())

    def cancel_power(self) -> None:
        with self.lock:
            self.countdown_cancelled = True
            self.countdown_sec = 0
        try:
            subprocess.run(
                ["shutdown", "/a"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                **no_window_kwargs(),
            )
        except Exception:
            pass


def _make_handler(runtime: AppRuntimeState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, payload: dict[str, Any], status: int = 200) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            if self.path == "/" or self.path.startswith("/?"):
                body = HTML_UI.encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if self.path == "/favicon.ico":
                if ICO_FILE.exists():
                    data = ICO_FILE.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "image/x-icon")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                else:
                    self.send_response(HTTPStatus.NO_CONTENT)
                    self.end_headers()
                return

            if self.path == "/api/state":
                self._send_json(runtime.snapshot())
                return

            if self.path == "/api/llm-config":
                self._send_json(_get_llm_config_payload())
                return

            self.send_response(HTTPStatus.NOT_FOUND)
            self.end_headers()

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0") or "0")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                body = {}

            if self.path == "/api/start":
                note = str(body.get("standupNote", "") or "")
                mode = str(body.get("powerMode", "keep") or "keep")
                started = runtime.start(note, mode)
                self._send_json({"ok": started})
                return

            if self.path == "/api/cancel-power":
                runtime.cancel_power()
                self._send_json({"ok": True})
                return

            if self.path == "/api/open-board":
                cfg = load_config()
                url = cfg.get("outputs", {}).get("feishu_app_url", "")
                if url:
                    webbrowser.open(url)
                self._send_json({"ok": bool(url)})
                return

            if self.path == "/api/close":
                with runtime.lock:
                    if not runtime.running and runtime.countdown_sec == 0:
                        runtime.should_exit = True
                self._send_json({"ok": True})
                return

            if self.path == "/api/llm-config":
                provider = str(body.get("provider") or "auto").strip()
                if provider not in LLM_PROVIDERS:
                    self._send_json({"error": "不支持的调用模式"}, status=400)
                    return
                api_base = str(body.get("api_base") or "").strip()
                if api_base and not api_base.startswith(("http://", "https://")):
                    self._send_json({"error": "接口地址需以 http:// 或 https:// 开头"}, status=400)
                    return
                model = str(body.get("model") or "").strip()
                api_key = str(body.get("api_key") or "").strip()
                clear_api_key = bool(body.get("clear_api_key"))
                active_site_id = str(body.get("active_site_id") or "").strip()[:64]
                try:
                    timeout_sec = max(5, min(180, int(body.get("timeout_sec") or 45)))
                except (TypeError, ValueError):
                    timeout_sec = 45

                cfg = load_config()
                llm_cfg = dict(cfg.get("llm") or {})
                prev_sites = {
                    s["id"]: s for s in _sanitize_custom_sites_raw(llm_cfg.get("custom_sites"))
                }

                if isinstance(body.get("custom_sites"), list):
                    next_sites: list[dict[str, str]] = []
                    seen_sids: set[str] = set()
                    for raw_s in body["custom_sites"]:
                        if not isinstance(raw_s, dict):
                            continue
                        sid = str(raw_s.get("id") or "").strip()[:64]
                        sname = str(raw_s.get("name") or "").strip()[:48]
                        sbase = str(raw_s.get("api_base") or "").strip()[:300]
                        if not sid or not sname or not sbase or sid in seen_sids:
                            continue
                        if not sbase.startswith(("http://", "https://")):
                            self._send_json({"error": f"站点「{sname}」地址需以 http:// 或 https:// 开头"}, status=400)
                            return
                        seen_sids.add(sid)
                        smodel = str(raw_s.get("model") or "").strip()[:160]
                        skey_in = str(raw_s.get("api_key") or "").strip()[:300]
                        sclear = bool(raw_s.get("clear_api_key"))
                        prev_skey = prev_sites.get(sid, {}).get("api_key", "")
                        if sclear and not skey_in:
                            skey_final = ""
                        elif skey_in:
                            skey_final = skey_in
                        else:
                            skey_final = prev_skey
                        next_sites.append(
                            {
                                "id": sid,
                                "name": sname,
                                "api_base": sbase,
                                "model": smodel,
                                "api_key": skey_final,
                            }
                        )
                        if len(next_sites) >= 30:
                            break
                    llm_cfg["custom_sites"] = next_sites
                else:
                    llm_cfg["custom_sites"] = list(prev_sites.values())

                active_custom = next(
                    (s for s in llm_cfg["custom_sites"] if s["id"] == active_site_id),
                    None,
                )
                if active_custom:
                    if api_base:
                        active_custom["api_base"] = api_base
                    if model:
                        active_custom["model"] = model
                    if clear_api_key and not api_key:
                        active_custom["api_key"] = ""
                    elif api_key:
                        active_custom["api_key"] = api_key

                llm_cfg["provider"] = provider
                llm_cfg["api_base"] = api_base
                llm_cfg["model"] = model
                llm_cfg["timeout_sec"] = timeout_sec
                llm_cfg["active_site_id"] = active_site_id
                if clear_api_key and not api_key:
                    llm_cfg["api_key"] = ""
                elif api_key:
                    llm_cfg["api_key"] = api_key
                elif active_custom:
                    llm_cfg["api_key"] = active_custom.get("api_key", "")

                cfg["llm"] = llm_cfg
                save_config(cfg)
                self._send_json(_get_llm_config_payload(cfg))
                return

            if self.path == "/api/llm-config/models":
                cfg = load_config()
                llm_cfg = dict(cfg.get("llm") or {})
                resolved = resolve_openai_compatible_config(cfg)
                site_id = str(body.get("site_id") or "").strip()[:64]
                api_base = str(body.get("api_base") or "").strip() or resolved["api_base"]
                api_key = (
                    str(body.get("api_key") or "").strip()
                    or _find_site_api_key(llm_cfg, site_id)
                    or resolved["api_key"]
                )
                try:
                    timeout_sec = max(5, min(60, int(body.get("timeout_sec") or 15)))
                except (TypeError, ValueError):
                    timeout_sec = 15
                res = fetch_llm_models(
                    api_base=api_base,
                    api_key=api_key,
                    timeout_sec=min(timeout_sec, 20),
                )
                self._send_json(res)
                return

            if self.path == "/api/llm-config/test":
                cfg = load_config()
                llm_cfg = dict(cfg.get("llm") or {})
                resolved = resolve_openai_compatible_config(cfg)
                site_id = str(body.get("site_id") or "").strip()[:64]
                api_base = str(body.get("api_base") or "").strip() or resolved["api_base"]
                api_key = (
                    str(body.get("api_key") or "").strip()
                    or _find_site_api_key(llm_cfg, site_id)
                    or resolved["api_key"]
                )
                model = str(body.get("model") or "").strip() or resolved["model"]
                try:
                    timeout_sec = max(5, min(60, int(body.get("timeout_sec") or 15)))
                except (TypeError, ValueError):
                    timeout_sec = 15
                res = test_llm_connection(
                    api_base=api_base,
                    api_key=api_key,
                    model=model,
                    timeout_sec=min(timeout_sec, 20),
                )
                self._send_json(res)
                return

            self.send_response(HTTPStatus.NOT_FOUND)
            self.end_headers()

    return Handler


def _get_center_position(win_w: int, win_h: int) -> tuple[int, int]:
    try:
        rect = wintypes.RECT()
        if ctypes.windll.user32.SystemParametersInfoW(48, 0, ctypes.byref(rect), 0):
            work_w = rect.right - rect.left
            work_h = rect.bottom - rect.top
            x = rect.left + max(0, (work_w - win_w) // 2)
            y = rect.top + max(0, (work_h - win_h) // 2)
            return x, y
    except Exception:
        pass
    try:
        user32 = ctypes.windll.user32
        screen_w = int(user32.GetSystemMetrics(0))
        screen_h = int(user32.GetSystemMetrics(1))
        return max(0, (screen_w - win_w) // 2), max(0, (screen_h - win_h) // 2)
    except Exception:
        return 100, 100


def _clear_edge_window_placement(profile_dir: Path) -> None:
    pref_path = profile_dir / "Default" / "Preferences"
    if not pref_path.exists():
        return
    try:
        data = json.loads(pref_path.read_text(encoding="utf-8"))
        browser = data.get("browser")
        if isinstance(browser, dict) and "window_placement" in browser:
            browser.pop("window_placement", None)
            pref_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _find_edge_binary() -> str | None:
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\Application\msedge.exe"),
    ]
    for path in candidates:
        if path and Path(path).exists():
            return path
    return None


def _run_smoke_check() -> None:
    assert not EMOJI_PATTERN.findall(HTML_UI), "Emoji found in HTML_UI!"
    runtime = AppRuntimeState(catchup=False)
    server = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(runtime))
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=5) as resp:
            assert resp.status == 200
            html_body = resp.read().decode("utf-8")
            assert "下班归档" in html_body
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=5) as resp:
            assert resp.status == 200
            st = json.loads(resp.read().decode("utf-8"))
            assert "core_groups" in st and "last_run_display" in st and "llm_summary" in st
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/llm-config", timeout=5) as resp:
            assert resp.status == 200
            llm_st = json.loads(resp.read().decode("utf-8"))
            assert "provider" in llm_st and "has_api_key" in llm_st and "api_key_masked" in llm_st
            assert "custom_sites" in llm_st and isinstance(llm_st["custom_sites"], list)
            assert all("api_key" not in s for s in llm_st["custom_sites"])
            assert "api_key" not in llm_st
    finally:
        server.shutdown()
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Offwork Radar modern desktop launcher")
    parser.add_argument("--catchup", action="store_true")
    parser.add_argument("--check-ui", action="store_true", help="Smoke-test local server & UI HTML")
    args = parser.parse_args()

    if args.check_ui:
        _run_smoke_check()
        return

    runtime = AppRuntimeState(catchup=args.catchup)
    server = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(runtime))
    port = server.server_address[1]
    srv_thread = threading.Thread(target=server.serve_forever, daemon=True)
    srv_thread.start()

    url = f"http://127.0.0.1:{port}/"
    edge_exe = _find_edge_binary()
    edge_proc: subprocess.Popen[bytes] | None = None

    if edge_exe:
        EDGE_PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        _clear_edge_window_placement(EDGE_PROFILE_DIR)
        win_x, win_y = _get_center_position(540, 650)
        edge_proc = subprocess.Popen(
            [
                edge_exe,
                f"--app={url}",
                "--window-size=540,650",
                f"--window-position={win_x},{win_y}",
                f"--user-data-dir={EDGE_PROFILE_DIR}",
                "--no-first-run",
                "--no-default-browser-check",
            ],
            shell=False,
        )
    else:
        webbrowser.open(url)

    try:
        while True:
            time.sleep(0.5)
            with runtime.lock:
                should_exit = runtime.should_exit
                busy = runtime.running or runtime.countdown_sec > 0
                stale = (time.monotonic() - runtime.last_heartbeat) > 15.0
            if should_exit and not busy:
                break
            if edge_proc is not None and edge_proc.poll() is not None and not busy and stale:
                break
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
