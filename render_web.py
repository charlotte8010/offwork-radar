"""Minimal Swiss / Flat Design single-file web dashboard generator (strictly zero emoji)."""

from __future__ import annotations

import html
import json
from pathlib import Path
from typing import Any

from analyzer import strip_emoji


HTML_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>工作归档与早会看板</title>
  <style>
    :root {
      --bg: #F8FAFC;
      --surface: #FFFFFF;
      --surface-muted: #F1F5F9;
      --border: #E2E8F0;
      --text: #1E293B;
      --text-muted: #64748B;
      --primary: #2563EB;
      --primary-soft: #EFF6FF;
      --primary-border: #BFDBFE;
      --danger: #DC2626;
      --warning: #D97706;
      --neutral: #94A3B8;
      --success: #059669;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .container {
      max-width: 1024px;
      margin: 0 auto;
      padding: 28px 20px 64px;
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 24px;
    }
    .title {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .meta-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      font-size: 12px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 500;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .btn:hover { border-color: #CBD5E1; background: var(--surface-muted); }
    .btn-primary {
      background: var(--primary);
      border-color: var(--primary);
      color: #FFFFFF;
    }
    .btn-primary:hover { background: #1D4ED8; border-color: #1D4ED8; }
    .btn-link {
      border: none;
      background: transparent;
      color: var(--primary);
      padding: 0;
      font-size: 12px;
      cursor: pointer;
    }
    .btn-link:hover { text-decoration: underline; }

    /* Core groups drawer */
    .drawer {
      margin-bottom: 20px;
      padding: 12px 16px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      display: none;
    }
    .drawer.open { display: block; }
    .drawer-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-muted);
      margin-bottom: 8px;
    }
    .group-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .group-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      font-size: 12px;
      background: var(--bg);
    }
    .group-reason {
      color: var(--text-muted);
      font-size: 11px;
    }

    /* Pinned Morning Standup */
    .standup-card {
      background: var(--surface);
      border: 1px solid var(--primary-border);
      border-top: 3px solid var(--primary);
      border-radius: 8px;
      padding: 16px 18px;
      margin-bottom: 24px;
    }
    .section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
    }
    .section-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      background: var(--surface-muted);
      color: var(--text-muted);
      border: 1px solid var(--border);
    }
    .badge-primary {
      background: var(--primary-soft);
      color: var(--primary);
      border-color: var(--primary-border);
    }
    .standup-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .standup-item {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg);
      cursor: pointer;
    }
    .standup-item.done { opacity: 0.55; }
    .standup-item.done .item-text { text-decoration: line-through; color: var(--text-muted); }
    .standup-add {
      display: flex;
      gap: 8px;
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }
    .input {
      flex: 1;
      height: 32px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface);
      color: var(--text);
      font-size: 13px;
      outline: none;
    }
    .input:focus { border-color: var(--primary); }

    /* Category Tabs & Filters */
    .tabs-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
      margin-bottom: 12px;
    }
    .tab {
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-muted);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      font-variant-numeric: tabular-nums;
    }
    .tab:hover { color: var(--text); background: var(--surface-muted); }
    .tab.active {
      background: var(--surface);
      color: var(--primary);
      border-color: var(--border);
    }
    .filters-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
    }
    .chip-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .chip {
      padding: 3px 9px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text-muted);
      font-size: 12px;
      cursor: pointer;
    }
    .chip.active {
      background: var(--primary-soft);
      color: var(--primary);
      border-color: var(--primary-border);
    }
    .toggle-row {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      font-size: 12px;
      color: var(--text-muted);
    }
    .toggle-row label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
    }

    /* Todo Rows */
    .todo-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .todo-row {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px 14px;
      transition: border-color 0.15s ease;
    }
    .todo-row:hover { border-color: #CBD5E1; }
    .todo-row.done { opacity: 0.55; }
    .todo-main {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .todo-left {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-width: 0;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      margin-top: 6px;
      flex-shrink: 0;
    }
    .dot-high { background: var(--danger); }
    .dot-medium { background: var(--warning); }
    .dot-low { background: var(--neutral); }
    .todo-title {
      font-weight: 500;
      color: var(--text);
      word-break: break-word;
    }
    .todo-row.done .todo-title { text-decoration: line-through; color: var(--text-muted); }
    .todo-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .due {
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: var(--text-muted);
      padding: 2px 7px;
      border-radius: 4px;
      background: var(--surface-muted);
    }
    .todo-meta {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px 14px;
      margin-top: 8px;
      padding-left: 26px;
      font-size: 12px;
      color: var(--text-muted);
    }
    .meta-k { color: var(--text); font-weight: 500; }
    .source-link {
      color: var(--primary);
      text-decoration: none;
    }
    .source-link:hover { text-decoration: underline; }
    .img-chip-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      font-size: 11px;
      border-radius: 4px;
      border: 1px solid var(--primary-border);
      background: var(--primary-soft);
      color: var(--primary);
      cursor: pointer;
    }
    .img-chip-btn:hover { background: #DBEAFE; }
    .lightbox {
      position: fixed;
      inset: 0;
      z-index: 999;
      background: rgba(0, 0, 0, 0.82);
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      padding: 16px;
    }
    .lightbox.open { display: flex; }
    .lightbox-bar {
      width: 100%;
      max-width: 960px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 8px;
      background: rgba(15, 23, 42, 0.88);
      color: #FFFFFF;
      font-size: 12px;
    }
    .lightbox-stage {
      flex: 1;
      min-height: 0;
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 12px;
      overflow: auto;
      padding: 12px 0;
    }
    .lightbox-stage img {
      max-height: 78vh;
      max-width: 90vw;
      object-fit: contain;
      border-radius: 6px;
      background: #0F172A;
    }
    .empty {
      padding: 28px;
      text-align: center;
      color: var(--text-muted);
      background: var(--surface);
      border: 1px dashed var(--border);
      border-radius: 8px;
      font-size: 13px;
    }
    input[type="checkbox"] {
      width: 15px;
      height: 15px;
      margin-top: 2px;
      accent-color: var(--primary);
      cursor: pointer;
      flex-shrink: 0;
    }
    @media (max-width: 720px) {
      .todo-meta { grid-template-columns: 1fr; padding-left: 24px; }
      .todo-main { flex-direction: column; gap: 6px; }
      .todo-right { padding-left: 24px; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="header">
      <div>
        <h1 class="title">工作归档与早会看板</h1>
        <div class="meta-row" style="margin-top:4px;">
          <span>最近归档：__LAST_RUN__</span>
          <span>|</span>
          <span>时间窗：__WINDOW_LABEL__</span>
          <span>|</span>
          <button class="btn-link" onclick="toggleDrawer()">核心群覆盖：__CORE_COUNT__ 个（点击查看）</button>
          <span>|</span>
          <span>待办进度：<strong id="progress-text">0 / 0</strong></span>
        </div>
      </div>
      <div class="meta-row">
        __DOC_LINK_HTML__
        <button class="btn" onclick="resetLocalProgress()">重置本地勾选</button>
      </div>
    </header>

    <section id="core-drawer" class="drawer">
      <div class="drawer-title">本次自动纳入扫描的核心群聊（支持新版本群与置顶群自动发现）</div>
      <div class="group-grid" id="core-groups-box"></div>
    </section>

    <section class="standup-card">
      <div class="section-head">
        <h2 class="section-title">
          明日早会
          <span class="badge badge-primary" id="standup-count">0 条</span>
        </h2>
        <div style="display:flex; gap:8px;">
          <button class="btn" id="btn-toggle-standup-done" onclick="toggleStandupHideDone()">隐藏已讲项</button>
          <button class="btn btn-primary" id="btn-copy-standup" onclick="copyStandup()">复制口播稿</button>
        </div>
      </div>
      <div class="standup-list" id="standup-list"></div>
      <div class="standup-add">
        <input id="standup-input" class="input" type="text" placeholder="补充一条明天早会要同步的事项，回车添加" onkeydown="if(event.key==='Enter') addCustomStandup()" />
        <button class="btn btn-primary" onclick="addCustomStandup()">添加</button>
      </div>
    </section>

    <section>
      <div class="section-head" style="margin-bottom:8px;">
        <h2 class="section-title">待办清单</h2>
      </div>
      <div class="tabs-bar" id="tabs-bar"></div>
      <div class="filters-bar">
        <div class="chip-row" id="subtag-bar"></div>
        <div class="toggle-row">
          <label><input type="checkbox" id="flt-urgent" onchange="renderTodos()" /> 仅看临近截止</label>
          <label><input type="checkbox" id="flt-promise" onchange="renderTodos()" /> 仅看个人承诺</label>
          <label><input type="checkbox" id="flt-hide-done" onchange="renderTodos()" /> 隐藏已完成</label>
        </div>
      </div>
      <div class="todo-list" id="todo-list"></div>
    </section>
  </div>

  <div id="img-lightbox" class="lightbox" onclick="if(event.target===this) closeLightbox()">
    <div class="lightbox-bar">
      <span id="lb-caption">图片预览</span>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn" id="lb-prev" onclick="stepLightbox(-1)">上一张</button>
        <button class="btn" id="lb-next" onclick="stepLightbox(1)">下一张</button>
        <button class="btn" onclick="closeLightbox()">关闭</button>
      </div>
    </div>
    <div class="lightbox-stage" onclick="if(event.target===this) closeLightbox()">
      <img id="lb-image" src="" alt="关联图片" />
    </div>
  </div>

  <script>
    const INITIAL_DATA = __DATA_JSON__;
    const LS_DONE_KEY = "offwork_radar_done_v1";
    const LS_CUSTOM_STANDUP_KEY = "offwork_radar_custom_standup_v1";

    let doneMap = {};
    let customStandup = [];
    let activeCategory = "全部";
    let activeSubTag = "全部";
    let hideStandupDone = false;

    try { doneMap = JSON.parse(localStorage.getItem(LS_DONE_KEY) || "{}"); } catch (e) {}
    try { customStandup = JSON.parse(localStorage.getItem(LS_CUSTOM_STANDUP_KEY) || "[]"); } catch (e) {}

    function saveDoneMap() {
      try { localStorage.setItem(LS_DONE_KEY, JSON.stringify(doneMap)); } catch (e) {}
    }
    function saveCustomStandup() {
      try { localStorage.setItem(LS_CUSTOM_STANDUP_KEY, JSON.stringify(customStandup)); } catch (e) {}
    }

    function isDone(id, serverDone) {
      return Object.prototype.hasOwnProperty.call(doneMap, id) ? !!doneMap[id] : !!serverDone;
    }

    function toggleItemDone(id, current) {
      doneMap[id] = !current;
      saveDoneMap();
      renderAll();
    }

    function resetLocalProgress() {
      doneMap = {};
      customStandup = [];
      saveDoneMap();
      saveCustomStandup();
      renderAll();
    }

    function toggleDrawer() {
      document.getElementById("core-drawer").classList.toggle("open");
    }

    function renderCoreGroups() {
      const box = document.getElementById("core-groups-box");
      const groups = INITIAL_DATA.core_groups || [];
      box.innerHTML = groups.map(g =>
        `<span class="group-pill"><span>${esc(g.name)}</span><span class="group-reason">${esc(g.reason)}</span></span>`
      ).join("");
    }

    function getStandupItems() {
      return [...customStandup, ...(INITIAL_DATA.standup || [])];
    }

    function toggleStandupHideDone() {
      hideStandupDone = !hideStandupDone;
      document.getElementById("btn-toggle-standup-done").textContent = hideStandupDone ? "显示已讲项" : "隐藏已讲项";
      renderStandup();
    }

    function renderStandup() {
      const all = getStandupItems();
      const visible = hideStandupDone ? all.filter(x => !isDone(x.id, x.done)) : all;
      const openCnt = all.filter(x => !isDone(x.id, x.done)).length;
      document.getElementById("standup-count").textContent = `${openCnt} / ${all.length} 条待讲`;

      const box = document.getElementById("standup-list");
      if (!visible.length) {
        box.innerHTML = `<div class="empty">暂无早会条目，可在下方输入框随时补充。</div>`;
        return;
      }
      box.innerHTML = visible.map(item => {
        const checked = isDone(item.id, item.done);
        const imgs = item.source_images || [];
        const imgBtn = imgs.length
          ? `<button type="button" class="img-chip-btn" onclick="event.stopPropagation(); openLightbox('st', '${esc(item.id)}')">${imgs.length > 1 ? `图片 (${imgs.length})` : "图片"}</button>`
          : "";
        const srcHtml = item.source_url
          ? `<a class="source-link" href="${esc(item.source_url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">查看来源</a>`
          : (item.source_label ? `<span style="color:var(--text-muted);font-size:12px;">${esc(item.source_label)}</span>` : "");
        return `
          <div class="standup-item ${checked ? "done" : ""}" onclick="toggleItemDone('${esc(item.id)}', ${checked})">
            <input type="checkbox" ${checked ? "checked" : ""} onclick="event.stopPropagation(); toggleItemDone('${esc(item.id)}', ${checked})" />
            <span class="badge">${esc(item.kind || "个人备忘")}</span>
            <span class="item-text" style="flex:1;">${esc(item.text)}</span>
            ${imgBtn}
            ${srcHtml}
          </div>
        `;
      }).join("");
    }

    function addCustomStandup() {
      const el = document.getElementById("standup-input");
      const val = (el.value || "").trim();
      if (!val) return;
      customStandup.unshift({
        id: "st_custom_" + Date.now(),
        kind: "个人备忘",
        text: val,
        source_label: "页面补充",
        source_url: "",
        done: false
      });
      el.value = "";
      saveCustomStandup();
      renderStandup();
    }

    function copyStandup() {
      const items = getStandupItems().filter(x => !isDone(x.id, x.done));
      const lines = items.map((x, idx) => `${idx + 1}. [${x.kind}] ${x.text}`);
      const txt = "明日早会同步清单：\n" + (lines.length ? lines.join("\n") : "暂无待同步事项");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).catch(() => {});
      }
      const btn = document.getElementById("btn-copy-standup");
      btn.textContent = "已复制";
      setTimeout(() => { btn.textContent = "复制口播稿"; }, 1400);
    }

    function renderTabs() {
      const todos = INITIAL_DATA.todos || [];
      const catCounts = new Map();
      catCounts.set("全部", todos.filter(t => !isDone(t.id, t.done)).length);
      for (const c of (INITIAL_DATA.categories || [])) {
        catCounts.set(c, 0);
      }
      for (const t of todos) {
        const c = t.category || "日常协作";
        if (!catCounts.has(c)) catCounts.set(c, 0);
        if (!isDone(t.id, t.done)) catCounts.set(c, catCounts.get(c) + 1);
      }
      const bar = document.getElementById("tabs-bar");
      bar.innerHTML = Array.from(catCounts.entries()).map(([cat, openCnt]) => `
        <button class="tab ${activeCategory === cat ? "active" : ""}" onclick="selectCategory('${esc(cat)}')">
          ${esc(cat)} (${openCnt})
        </button>
      `).join("");
    }

    function selectCategory(cat) {
      activeCategory = cat;
      activeSubTag = "全部";
      renderTabs();
      renderTodos();
    }

    function selectSubTag(tag) {
      activeSubTag = tag;
      renderTodos();
    }

    function isUrgentDue(due) {
      if (!due || due === "待定") return false;
      if (due === "本版本内") return true;
      const d = new Date(due);
      if (isNaN(d.getTime())) return false;
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const diffDays = (d.getTime() - today.getTime()) / 86400000;
      return diffDays <= 2;
    }

    function renderTodos() {
      const all = INITIAL_DATA.todos || [];
      const totalDone = all.filter(t => isDone(t.id, t.done)).length;
      document.getElementById("progress-text").textContent = `${totalDone} / ${all.length}`;

      const byCat = activeCategory === "全部" ? all : all.filter(t => (t.category || "日常协作") === activeCategory);

      // Sub-tags inside current category
      const tags = new Set(["全部"]);
      byCat.forEach(t => { if (t.sub_tag) tags.add(t.sub_tag); });
      document.getElementById("subtag-bar").innerHTML = Array.from(tags).map(tg => `
        <button class="chip ${activeSubTag === tg ? "active" : ""}" onclick="selectSubTag('${esc(tg)}')">${esc(tg)}</button>
      `).join("");

      const onlyUrgent = document.getElementById("flt-urgent").checked;
      const onlyPromise = document.getElementById("flt-promise").checked;
      const hideDone = document.getElementById("flt-hide-done").checked;

      const filtered = byCat.filter(t => {
        if (activeSubTag !== "全部" && t.sub_tag !== activeSubTag) return false;
        const checked = isDone(t.id, t.done);
        if (hideDone && checked) return false;
        if (onlyUrgent && !isUrgentDue(t.due_date) && t.priority !== "high") return false;
        if (onlyPromise && !t.is_self_promise) return false;
        return true;
      });

      const list = document.getElementById("todo-list");
      if (!filtered.length) {
        list.innerHTML = `<div class="empty">当前筛选条件下暂无待办事项。</div>`;
        return;
      }

      list.innerHTML = filtered.map(t => {
        const checked = isDone(t.id, t.done);
        const dotCls = t.priority === "high" ? "dot-high" : (t.priority === "low" ? "dot-low" : "dot-medium");
        const srcEl = t.source_url
          ? `<a class="source-link" href="${esc(t.source_url)}" target="_blank" rel="noopener">${esc(t.source_label || "查看原文")}</a>`
          : esc(t.source_label || "飞书消息");
        const imgs = t.source_images || [];
        const imgBtn = imgs.length
          ? `<button type="button" class="img-chip-btn" onclick="openLightbox('td', '${esc(t.id)}')">${imgs.length > 1 ? `图片 (${imgs.length})` : "图片"}</button>`
          : "";
        const promiseBadge = t.is_self_promise ? `<span class="badge badge-primary">个人承诺</span>` : "";
        return `
          <div class="todo-row ${checked ? "done" : ""}">
            <div class="todo-main">
              <div class="todo-left">
                <input type="checkbox" ${checked ? "checked" : ""} onchange="toggleItemDone('${esc(t.id)}', ${checked})" />
                <span class="dot ${dotCls}" title="优先级"></span>
                <span class="todo-title">${esc(t.title)}</span>
              </div>
              <div class="todo-right">
                ${promiseBadge}
                <span class="badge">${esc(t.sub_tag || "常规")}</span>
                <span class="due">截止：${esc(t.due_date || "待定")}</span>
              </div>
            </div>
            <div class="todo-meta">
              <div><span class="meta-k">需准备：</span>${esc(t.prepare || "暂无")}</div>
              <div><span class="meta-k">需沟通：</span>${esc(t.ask_who || "暂无需追问")}</div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><span class="meta-k">来源：</span>${srcEl}${imgBtn}</div>
            </div>
          </div>
        `;
      }).join("");
    }

    let lbImages = [];
    let lbIndex = 0;

    function openLightbox(kind, id) {
      const pool = kind === "st" ? getStandupItems() : (INITIAL_DATA.todos || []);
      const found = pool.find(x => x.id === id);
      if (!found || !(found.source_images || []).length) return;
      lbImages = found.source_images;
      lbIndex = 0;
      renderLightbox();
      document.getElementById("img-lightbox").classList.add("open");
    }

    function closeLightbox() {
      document.getElementById("img-lightbox").classList.remove("open");
    }

    function stepLightbox(delta) {
      const next = lbIndex + delta;
      if (next < 0 || next >= lbImages.length) return;
      lbIndex = next;
      renderLightbox();
    }

    function renderLightbox() {
      const img = lbImages[lbIndex];
      if (!img) return;
      document.getElementById("lb-caption").textContent = `${lbIndex + 1} / ${lbImages.length}  ${img.label || ""}`;
      document.getElementById("lb-image").src = img.local_url || img.downloadUrl || "";
      document.getElementById("lb-prev").disabled = lbIndex <= 0;
      document.getElementById("lb-next").disabled = lbIndex >= lbImages.length - 1;
    }

    window.addEventListener("keydown", function (e) {
      if (!document.getElementById("img-lightbox").classList.contains("open")) return;
      if (e.key === "Escape") closeLightbox();
      if (e.key === "ArrowLeft") stepLightbox(-1);
      if (e.key === "ArrowRight") stepLightbox(1);
    });

    function esc(str) {
      return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function renderAll() {
      renderCoreGroups();
      renderStandup();
      renderTabs();
      renderTodos();
    }

    renderAll();
  </script>
</body>
</html>
"""


def _attach_local_image_urls(items: list[dict[str, Any]], img_cache: dict[str, dict[str, str]]) -> list[dict[str, Any]]:
    enriched: list[dict[str, Any]] = []
    for it in items:
        cp = dict(it)
        imgs = cp.get("source_images") or []
        if imgs:
            new_imgs: list[dict[str, Any]] = []
            for img in imgs:
                if not isinstance(img, dict):
                    continue
                img_cp = dict(img)
                c_entry = img_cache.get(str(img_cp.get("key", "") or ""), {})
                local_file = str(c_entry.get("local_file", "") or "")
                if local_file:
                    img_cp["local_url"] = f"../.img_cache/{local_file}"
                new_imgs.append(img_cp)
            cp["source_images"] = new_imgs
        enriched.append(cp)
    return enriched


def render_dashboard(state: dict[str, Any], cfg: dict[str, Any], out_dir: Path) -> Path:
    """Render clean zero-emoji HTML dashboard into dist/index.html."""
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "index.html"

    img_cache: dict[str, dict[str, str]] = {}
    cache_path = out_dir.parent / ".image_cache.json"
    if cache_path.exists():
        try:
            loaded = json.loads(cache_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                img_cache = loaded
        except Exception:
            pass

    categories = list(cfg.get("categories", []))
    for td in state.get("todos", []):
        cat = strip_emoji(td.get("category", "日常协作"))
        if cat and cat not in categories:
            categories.append(cat)

    payload = {
        "core_groups": [
            {"name": strip_emoji(g.get("name", "")), "reason": strip_emoji(g.get("reason", ""))}
            for g in state.get("core_groups", [])
        ],
        "categories": [strip_emoji(c) for c in categories],
        "standup": _attach_local_image_urls(state.get("standup", []), img_cache),
        "todos": _attach_local_image_urls(state.get("todos", []), img_cache),
    }

    doc_url = cfg.get("outputs", {}).get("feishu_doc_url", "")
    doc_link_html = (
        f'<a class="btn" href="{html.escape(doc_url)}" target="_blank" rel="noopener">打开飞书文档</a>'
        if doc_url
        else ""
    )

    page = HTML_TEMPLATE
    page = page.replace("__LAST_RUN__", html.escape(strip_emoji(state.get("last_run_display", "刚刚"))))
    page = page.replace("__WINDOW_LABEL__", html.escape(strip_emoji(state.get("window_label", "近24小时"))))
    page = page.replace("__CORE_COUNT__", str(len(payload["core_groups"])))
    page = page.replace("__DOC_LINK_HTML__", doc_link_html)
    page = page.replace("__DATA_JSON__", json.dumps(payload, ensure_ascii=False))

    out_file.write_text(page, encoding="utf-8")
    return out_file
