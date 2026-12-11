/* =========================================================
   app.js — UI logic for Qwen Chat
   ---------------------------------------------------------
   Sections:
     1. Config (strings, default settings, settings schema)
     2. Utilities
     3. Storage (localStorage)
     4. State & chat model
     5. Markdown renderer
     6. Rendering (chat list, messages, composer, status)
     7. Sending / receiving flow
     8. Python → JS API  (window.chatbot)
     9. Settings panel
    10. Modal, toasts, theme, sidebar
    11. Event wiring & init
   ========================================================= */
(function () {
  'use strict';

  /* ======================= 1. CONFIG ======================= */

  const STRINGS = {
    newChat: 'New chat',
    noChats: 'No conversations yet',
    typing: 'typing…',
    online: 'Online',
    demo: 'Demo mode (mock backend)',
    offline: 'Python backend not found',
    connecting: 'Connecting…',
    generating: 'Generating…',
    copy: 'Copy', copied: 'Copied',
    regenerate: 'Regenerate', retry: 'Retry',
    stopped: 'stopped',
    renameTitle: 'Rename chat', renameText: 'Choose a new name for this conversation.',
    deleteTitle: 'Delete chat', deleteText: 'This conversation will be removed permanently.',
    delete: 'Delete', save: 'Save', cancel: 'Cancel',
    settingsSaved: 'Settings saved',
    settingsReset: 'Defaults restored — press Save to apply',
    busy: 'Wait for the current answer or press Stop',
    lightMode: 'Light mode', darkMode: 'Dark mode',
    today: 'Today', yesterday: 'Yesterday'
  };

  const DEFAULT_SETTINGS = Object.freeze({
    model: 'qwen4',
    system_prompt: 'You are a helpful assistant.',
    temperature: 0.7,
    top_p: 0.8,
    top_k: 20,
    max_tokens: 2048,
    presence_penalty: 0,
    repetition_penalty: 1.05,
    seed: null,
    enable_thinking: false,
    stream: true,
    context_messages: 20
  });

  /** Drives the settings form. Add a row here to add a setting. */
  const SETTINGS_SCHEMA = [
    { key: 'model', label: 'Model', type: 'text', hint: 'Model name sent to the API.' },
    { key: 'system_prompt', label: 'System prompt', type: 'textarea', hint: 'Instructions that shape every answer.' },
    { key: 'temperature', label: 'Temperature', type: 'range', min: 0, max: 2, step: 0.05, hint: 'Higher = more creative, lower = more focused.' },
    { key: 'top_p', label: 'Top P', type: 'range', min: 0, max: 1, step: 0.01, hint: 'Nucleus sampling: only tokens within this probability mass.' },
    { key: 'top_k', label: 'Top K', type: 'number', min: 0, max: 200, step: 1, hint: 'Sample from the K most likely tokens (0 = off).' },
    { key: 'max_tokens', label: 'Max tokens', type: 'number', min: 1, max: 32768, step: 1, hint: 'Maximum length of the answer.' },
    { key: 'presence_penalty', label: 'Presence penalty', type: 'range', min: -2, max: 2, step: 0.1, hint: 'Positive values push the model to new topics.' },
    { key: 'repetition_penalty', label: 'Repetition penalty', type: 'range', min: 1, max: 2, step: 0.01, hint: 'Above 1 discourages repeating text.' },
    { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, nullable: true, hint: 'Same seed + same input = same answer. Empty = random.' },
    { key: 'context_messages', label: 'Context messages', type: 'number', min: 0, max: 200, step: 1, hint: 'How many previous messages are sent as history.' },
    { key: 'enable_thinking', label: 'Enable thinking', type: 'toggle', hint: 'Qwen reasoning mode. Reasoning appears in a collapsible block.' },
    { key: 'stream', label: 'Stream responses', type: 'toggle', hint: 'Show the answer word by word as it is generated.' }
  ];

  const STORAGE = { settings: 'qc.settings', chats: 'qc.chats', active: 'qc.active', theme: 'qc.theme' };
  const NEAR_BOTTOM_PX = 80;

  /* ======================= 2. UTILITIES ======================= */

  const $ = (sel, root = document) => root.querySelector(sel);

  function uid(prefix = 'id') {
    const rnd = (crypto && crypto.getRandomValues)
      ? Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(36)).join('')
      : Math.random().toString(36).slice(2);
    return `${prefix}_${Date.now().toString(36)}${rnd}`;
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    (Array.isArray(children) ? children : [children]).forEach(c => {
      if (c != null) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    });
    return node;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function dayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }

  function formatDay(ts) {
    const now = new Date();
    if (dayKey(ts) === dayKey(now)) return STRINGS.today;
    if (dayKey(ts) === dayKey(now.getTime() - 864e5)) return STRINGS.yesterday;
    return new Date(ts).toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function formatListTime(ts) {
    return dayKey(ts) === dayKey(Date.now())
      ? formatTime(ts)
      : new Date(ts).toLocaleDateString([], { day: '2-digit', month: '2-digit' });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      // Fallback for webviews without clipboard permission
      const ta = el('textarea', { style: 'position:fixed;opacity:0' });
      ta.value = text;
      document.body.append(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { /* ignore */ }
      ta.remove();
      return ok;
    }
  }

  const ICONS = {
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
    redo: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/></svg>'
  };

  /* ======================= 3. STORAGE ======================= */

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function store(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (e) { console.warn('[storage] could not save', key, e); }
  }

  let saveTimer = null;
  /** Debounced save of chats (streaming calls this many times per second). */
  function saveChats(immediate = false) {
    clearTimeout(saveTimer);
    const write = () => {
      store(STORAGE.chats, state.chats);
      store(STORAGE.active, state.activeId);
    };
    if (immediate) write(); else saveTimer = setTimeout(write, 400);
  }

  /* ======================= 4. STATE & CHAT MODEL ======================= */

  const state = {
    chats: [],             // [{id, title, customTitle, createdAt, updatedAt, messages: [...]}]
    activeId: null,
    settings: { ...DEFAULT_SETTINGS },
    generating: null,      // {chatId, replyId, userMsgId} while waiting for an answer
    statusOverride: null   // text set by Python through chatbot.setStatus
  };

  /*
    Message shape:
    { id, role: 'user'|'assistant'|'error', content, thinking, ts,
      status: user → 'sending'|'sent'|'delivered'|'failed'
              bot  → 'pending'|'streaming'|'done'|'stopped' }
  */

  function sanitizeSettings(raw) {
    const out = { ...DEFAULT_SETTINGS };
    if (!raw || typeof raw !== 'object') return out;
    for (const f of SETTINGS_SCHEMA) {
      const v = raw[f.key];
      if (v === undefined) continue;
      if (f.type === 'toggle') out[f.key] = !!v;
      else if (f.type === 'text' || f.type === 'textarea') out[f.key] = String(v);
      else if (v === null || v === '') out[f.key] = f.nullable ? null : DEFAULT_SETTINGS[f.key];
      else {
        let n = Number(v);
        if (!Number.isFinite(n)) n = DEFAULT_SETTINGS[f.key];
        n = Math.min(f.max, Math.max(f.min, n));
        if (f.step >= 1) n = Math.round(n);
        out[f.key] = n;
      }
    }
    if (!out.model.trim()) out.model = DEFAULT_SETTINGS.model;
    return out;
  }

  function getChat(id) { return state.chats.find(c => c.id === id) || null; }
  function activeChat() { return getChat(state.activeId); }

  function createChat() {
    const chat = { id: uid('chat'), title: STRINGS.newChat, customTitle: false, createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    state.chats.unshift(chat);
    return chat;
  }

  function newChat() {
    // Re-use the current chat if it is still empty
    const cur = activeChat();
    if (cur && cur.messages.length === 0) { closeSidebar(); input.focus(); return cur; }
    const chat = createChat();
    setActiveChat(chat.id);
    saveChats(true);
    input.focus();
    return chat;
  }

  function setActiveChat(id) {
    if (!getChat(id)) return;
    state.activeId = id;
    store(STORAGE.active, id);
    renderChatList();
    renderMessages();
    updateComposer();
    closeSidebar();
  }

  function touchChat(chat) {
    chat.updatedAt = Date.now();
    // move to top of the list, like WhatsApp
    const i = state.chats.indexOf(chat);
    if (i > 0) { state.chats.splice(i, 1); state.chats.unshift(chat); }
  }

  function autoTitle(chat, text) {
    if (chat.customTitle || chat.title !== STRINGS.newChat) return;
    const clean = text.replace(/\s+/g, ' ').trim();
    chat.title = clean.length > 40 ? clean.slice(0, 40) + '…' : (clean || STRINGS.newChat);
  }

  async function renameChat(id) {
    const chat = getChat(id);
    if (!chat) return;
    const name = await openModal({ title: STRINGS.renameTitle, text: STRINGS.renameText, input: chat.title, ok: STRINGS.save });
    if (name == null || !name.trim()) return;
    chat.title = name.trim().slice(0, 80);
    chat.customTitle = true;
    saveChats(true);
    renderChatList();
    renderHeader();
  }

  async function deleteChat(id) {
    const chat = getChat(id);
    if (!chat) return;
    const ok = await openModal({ title: STRINGS.deleteTitle, text: STRINGS.deleteText, ok: STRINGS.delete });
    if (ok == null) return;
    if (state.generating && state.generating.chatId === id) stopGeneration();
    state.chats = state.chats.filter(c => c.id !== id);
    Bridge.call('delete_chat', { chat_id: id }).catch(() => {});
    if (state.activeId === id) {
      state.activeId = (state.chats[0] || createChat()).id;
    }
    saveChats(true);
    setActiveChat(state.activeId);
  }

  function findMessage(chat, msgId) {
    return chat ? chat.messages.find(m => m.id === msgId) || null : null;
  }

  /* ======================= 5. MARKDOWN RENDERER ======================= */
  /*
    Small, dependency-free Markdown → HTML.
    Security: all text is HTML-escaped BEFORE formatting is applied,
    and links only accept http(s)/mailto, so model output cannot inject HTML/JS.
    Supports: ``` code fences (also unclosed while streaming), `inline code`,
    **bold**, *italic*, _italic_, ~~strike~~, [links](url), # headings,
    - / * / + lists, 1. lists, > quotes, --- rules, line breaks.
  */
  function renderMarkdown(src) {
    if (!src) return '';
    const blocks = [];
    // 1) pull out fenced code blocks (an unclosed fence runs to the end — streaming)
    let text = String(src).replace(/\r\n?/g, '\n')
      .replace(/(^|\n)```([^\n`]*)\n?([\s\S]*?)(?:\n```[ \t]*(?=\n|$)|$)/g, (_, pre, lang, code) => {
        blocks.push({ lang: lang.trim(), code });
        return `${pre}\u0000${blocks.length - 1}\u0000`;
      });

    const lines = text.split('\n');
    const out = [];
    let para = [];
    let list = null; // {type:'ul'|'ol', items:[]}
    let quote = [];

    const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
    const flushList = () => {
      if (list) { out.push(`<${list.type}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.type}>`); list = null; }
    };
    const flushQuote = () => { if (quote.length) { out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`); quote = []; } };
    const flushAll = () => { flushPara(); flushList(); flushQuote(); };

    for (const line of lines) {
      let m;
      if ((m = line.match(/^\u0000(\d+)\u0000$/))) {
        flushAll();
        out.push(codeBlock(blocks[+m[1]]));
      } else if (/^\s*$/.test(line)) {
        flushAll();
      } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
        flushAll();
        out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flushAll();
        out.push('<hr>');
      } else if ((m = line.match(/^\s*>\s?(.*)$/))) {
        flushPara(); flushList();
        quote.push(m[1]);
      } else if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
        flushPara(); flushQuote();
        if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; }
        list.items.push(m[1]);
      } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        flushPara(); flushQuote();
        if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; }
        list.items.push(m[1]);
      } else if (list && /^\s{2,}\S/.test(line)) {
        list.items[list.items.length - 1] += ' ' + line.trim(); // continuation of a list item
      } else {
        flushList(); flushQuote();
        para.push(line);
      }
    }
    flushAll();
    return out.join('');
  }

  function inline(s) {
    const codes = [];
    let t = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return `\u0001${codes.length - 1}\u0001`; });
    t = escapeHtml(t);
    t = t.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (all, label, url) => {
      const raw = url.replace(/&amp;/g, '&');
      if (!/^(https?:|mailto:)/i.test(raw)) return all;
      return `<a href="${escapeHtml(raw)}" data-external="1">${label}</a>`;
    });
    t = t.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
         .replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>')
         .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1<em>$2</em>')
         .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>')
         .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    return t.replace(/\u0001(\d+)\u0001/g, (_, i) => `<code>${escapeHtml(codes[+i])}</code>`);
  }

  function codeBlock({ lang, code }) {
    return `<div class="code"><div class="code__head"><span>${escapeHtml(lang || 'code')}</span>` +
           `<button type="button" class="code__copy">${STRINGS.copy}</button></div>` +
           `<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre></div>`;
  }

  /* ======================= 6. RENDERING ======================= */

  const chatListEl = $('#chatList');
  const messagesEl = $('#messages');
  const emptyEl = $('#emptyState');
  const input = $('#input');
  const sendBtn = $('#sendBtn');
  const jumpBtn = $('#jumpBtn');

  function lastPreview(chat) {
    if (state.generating && state.generating.chatId === chat.id) return STRINGS.typing;
    const m = [...chat.messages].reverse().find(x => x.content);
    if (!m) return '';
    const prefix = m.role === 'user' ? 'You: ' : '';
    return prefix + m.content.replace(/```[\s\S]*?(```|$)/g, '[code]').replace(/^\s*(#{1,6}|>|[-*+])\s+/gm, '').replace(/\*\*|__|~~|`/g, '').replace(/\s+/g, ' ').trim();
  }

  function renderChatList() {
    chatListEl.replaceChildren();
    if (!state.chats.length) {
      chatListEl.append(el('div', { class: 'chat-list__empty', text: STRINGS.noChats }));
      return;
    }
    for (const chat of state.chats) {
      const busy = state.generating && state.generating.chatId === chat.id;
      chatListEl.append(el('button', {
        type: 'button',
        class: 'chat-item' + (chat.id === state.activeId ? ' is-active' : '') + (busy ? ' is-busy' : ''),
        'data-id': chat.id,
        title: chat.title,
        onclick: () => setActiveChat(chat.id),
        ondblclick: () => renameChat(chat.id)
      }, [
        el('span', { class: 'chat-item__title', text: chat.title }),
        el('span', { class: 'chat-item__time', text: formatListTime(chat.updatedAt) }),
        el('span', { class: 'chat-item__preview', text: lastPreview(chat) || ' ' })
      ]));
    }
  }

  function renderHeader() {
    const chat = activeChat();
    $('#chatTitle').textContent = chat ? chat.title : STRINGS.newChat;
    document.title = (chat ? chat.title + ' — ' : '') + 'Qwen Chat';
    renderStatus();
  }

  function renderStatus() {
    const dot = $('#statusDot');
    const txt = $('#statusText');
    const busyHere = state.generating && state.generating.chatId === state.activeId;
    dot.className = 'dot';
    if (busyHere) {
      dot.classList.add('is-busy');
      txt.textContent = STRINGS.typing;
      return;
    }
    if (state.statusOverride) {
      if (state.statusOverride.online) dot.classList.add('is-online');
      txt.textContent = state.statusOverride.text;
      return;
    }
    const mode = Bridge.mode;
    if (mode === 'pywebview') { dot.classList.add('is-online'); txt.textContent = STRINGS.online; }
    else if (mode === 'mock') { dot.classList.add('is-online'); txt.textContent = STRINGS.demo; }
    else if (mode === 'offline') txt.textContent = STRINGS.offline;
    else txt.textContent = STRINGS.connecting;
  }

  /** Full re-render of the active chat's messages. */
  function renderMessages() {
    const chat = activeChat();
    messagesEl.replaceChildren(emptyEl);
    renderHeader();
    if (!chat || !chat.messages.length) { emptyEl.hidden = false; jumpBtn.hidden = true; return; }
    emptyEl.hidden = true;
    let lastDay = null;
    for (const msg of chat.messages) {
      const d = dayKey(msg.ts);
      if (d !== lastDay) { messagesEl.append(daySeparator(msg.ts)); lastDay = d; }
      messagesEl.append(buildMessage(msg, false));
    }
    refreshActions();
    scrollToBottom(false);
  }

  function daySeparator(ts) {
    return el('div', { class: 'day-sep', 'data-day': dayKey(ts), text: formatDay(ts) });
  }

  /** Append one message to the active chat view with the pop animation. */
  function appendMessage(chat, msg) {
    if (chat.id !== state.activeId) return;
    emptyEl.hidden = true;
    const prev = chat.messages[chat.messages.indexOf(msg) - 1];
    if (!prev || dayKey(prev.ts) !== dayKey(msg.ts)) messagesEl.append(daySeparator(msg.ts));
    const stick = isNearBottom() || msg.role === 'user';
    messagesEl.append(buildMessage(msg, true));
    refreshActions();
    if (stick) scrollToBottom(true);
  }

  function buildMessage(msg, animate) {
    const kind = msg.role === 'user' ? 'user' : msg.role === 'error' ? 'error' : 'bot';
    const node = el('div', { class: `msg msg--${kind}` + (animate ? ' is-new' : ''), 'data-id': msg.id });
    node.addEventListener('animationend', () => node.classList.remove('is-new'), { once: true });

    const bubble = el('div', { class: 'bubble' });
    if (kind === 'bot') {
      bubble.append(el('details', { class: 'thinking', hidden: true }, [
        el('summary', { text: 'Thinking' }),
        el('div', { class: 'thinking__body' })
      ]));
    }
    bubble.append(el('div', { class: 'content' }));
    bubble.append(el('div', { class: 'meta' }, [
      el('span', { class: 'meta__flag' }),
      el('span', { class: 'time' }),
      kind === 'user' ? el('span', { class: 'ticks' }) : null
    ]));
    node.append(bubble, el('div', { class: 'actions' }));
    updateMessageEl(msg, node);
    return node;
  }

  function msgNode(id) {
    return messagesEl.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
  }

  /** Update an existing message element in place (content, ticks, state). */
  function updateMessageEl(msg, node = msgNode(msg.id)) {
    if (!node) return;
    const content = $('.content', node);
    const isBot = msg.role === 'assistant';

    if (msg.role === 'user') {
      content.textContent = msg.content;
    } else if (isBot && !msg.content && (msg.status === 'pending' || msg.status === 'streaming')) {
      content.innerHTML = '<span class="typing" aria-label="typing"><i></i><i></i><i></i></span>';
    } else if (msg.role === 'error') {
      content.textContent = '⚠ ' + msg.content;
    } else {
      content.innerHTML = renderMarkdown(msg.content);
    }

    if (isBot) {
      const th = $('.thinking', node);
      if (msg.thinking) {
        th.hidden = false;
        const body = $('.thinking__body', th);
        body.textContent = msg.thinking;
        // auto-open while the model is thinking, collapse when the answer starts
        if (msg.status !== 'done' && msg.status !== 'stopped' && !msg.content) th.open = true;
        else if (th.dataset.userToggled !== '1') th.open = false;
      }
      node.classList.toggle('is-streaming', msg.status === 'streaming' && !!msg.content);
    }

    $('.time', node).textContent = formatTime(msg.ts);
    $('.meta__flag', node).textContent = msg.status === 'stopped' ? STRINGS.stopped : '';

    const ticks = $('.ticks', node);
    if (ticks) {
      const map = { sending: '🕓', sent: '✓', delivered: '✓✓', failed: '!' };
      ticks.textContent = map[msg.status] || '✓✓';
      ticks.classList.toggle('is-failed', msg.status === 'failed' || msg.status === 'sending');
      ticks.title = msg.status;
    }
  }

  /** Rebuild the action buttons (copy on all; regenerate only on the last bot answer; retry on errors). */
  function refreshActions() {
    const chat = activeChat();
    if (!chat) return;
    const last = chat.messages[chat.messages.length - 1];
    for (const msg of chat.messages) {
      const node = msgNode(msg.id);
      if (!node) continue;
      const box = $('.actions', node);
      box.replaceChildren();
      const busy = msg.status === 'pending' || msg.status === 'streaming';
      if (msg.role !== 'error' && msg.content && !busy) {
        box.append(actionButton(ICONS.copy, STRINGS.copy, async (btn) => {
          if (await copyText(msg.content)) flashLabel(btn, STRINGS.copied);
        }));
      }
      if (msg === last && !state.generating) {
        if (msg.role === 'assistant' && !busy) box.append(actionButton(ICONS.redo, STRINGS.regenerate, () => regenerate(chat.id)));
        if (msg.role === 'error') box.append(actionButton(ICONS.redo, STRINGS.retry, () => regenerate(chat.id)));
      }
    }
  }

  function actionButton(icon, label, fn) {
    const b = el('button', { type: 'button', html: icon }, [el('span', { text: label })]);
    b.addEventListener('click', () => fn(b));
    return b;
  }

  function flashLabel(btn, text) {
    const span = btn.querySelector('span') || btn;
    const old = span.textContent;
    span.textContent = text;
    setTimeout(() => { span.textContent = old; }, 1200);
  }

  // ---- render scheduling for streaming (max once per animation frame) ----
  const dirty = new Set();
  let rafPending = false;
  function scheduleRender(chat, msg) {
    if (chat.id !== state.activeId) return;
    dirty.add(msg);
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const stick = isNearBottom();
      dirty.forEach(m => updateMessageEl(m));
      dirty.clear();
      if (stick) scrollToBottom(false);
    });
  }

  // ---- scrolling ----
  function isNearBottom() {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < NEAR_BOTTOM_PX;
  }
  function scrollToBottom(smooth) {
    messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    jumpBtn.hidden = true;
  }

  // ---- composer ----
  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 180) + 'px';
  }

  function updateComposer() {
    const busy = !!state.generating;
    sendBtn.classList.toggle('is-stop', busy);
    sendBtn.setAttribute('aria-label', busy ? 'Stop generating' : 'Send message');
    sendBtn.title = busy ? 'Stop' : 'Send';
    sendBtn.disabled = !busy && !input.value.trim();
    renderStatus();
  }

  /* ======================= 7. SENDING / RECEIVING FLOW ======================= */

  /** Called when the user presses Enter or the send button. */
  function sendMessage(text) {
    text = (text || '').trim();
    if (!text) return;
    if (state.generating) { toast(STRINGS.busy); return; }

    const chat = activeChat() || newChat();
    const userMsg = { id: uid('msg'), role: 'user', content: text, ts: Date.now(), status: 'sending' };
    chat.messages.push(userMsg);
    autoTitle(chat, text);
    touchChat(chat);

    input.value = '';
    autoGrow();
    appendMessage(chat, userMsg);
    requestReply(chat, userMsg, false);
  }

  /** Build the history list sent to Python (messages before `upTo`). */
  function buildHistory(chat, upTo) {
    const n = state.settings.context_messages;
    if (n <= 0) return [];
    const idx = chat.messages.indexOf(upTo);
    return chat.messages.slice(0, idx < 0 ? undefined : idx)
      .filter(m => (m.role === 'user' || m.role === 'assistant') && m.content && m.status !== 'failed')
      .slice(-n)
      .map(m => ({ role: m.role, content: m.content }));
  }

  /** Create the bot placeholder and ask Python for an answer. */
  async function requestReply(chat, userMsg, regenerate) {
    const replyId = uid('reply');
    const botMsg = { id: replyId, role: 'assistant', content: '', thinking: '', ts: Date.now(), status: 'pending' };
    chat.messages.push(botMsg);
    state.generating = { chatId: chat.id, replyId, userMsgId: userMsg.id };

    appendMessage(chat, botMsg);
    renderChatList();
    renderHeader();
    updateComposer();
    saveChats(true);

    const payload = {
      chat_id: chat.id,
      message_id: userMsg.id,
      reply_id: replyId,
      text: userMsg.content,
      history: buildHistory(chat, userMsg),
      settings: { ...state.settings },
      regenerate: !!regenerate
    };

    let res;
    try {
      res = await Bridge.call('send_message', payload);
    } catch (err) {
      failReply(chat.id, replyId, err.message);
      return;
    }

    if (res && res.ok === false) {
      failReply(chat.id, replyId, res.error || 'Request rejected by backend');
      return;
    }
    if (userMsg.status === 'sending') {
      userMsg.status = 'sent';
      updateMessageEl(userMsg);
    }
    // Python may return the full answer directly instead of streaming.
    if (res && typeof res.reply === 'string') {
      api.receiveMessage(chat.id, res.reply, replyId);
    }
  }

  /** Remove the last answer (or error) and ask again with the same user message. */
  function regenerate(chatId) {
    if (state.generating) { toast(STRINGS.busy); return; }
    const chat = getChat(chatId);
    if (!chat) return;
    const last = chat.messages[chat.messages.length - 1];
    if (last && (last.role === 'assistant' || last.role === 'error')) {
      chat.messages.pop();
      const node = msgNode(last.id);
      if (node) node.remove();
    }
    const userMsg = [...chat.messages].reverse().find(m => m.role === 'user');
    if (!userMsg) return;
    userMsg.status = 'sending';
    updateMessageEl(userMsg);
    requestReply(chat, userMsg, true);
  }

  /** Stop button: tell Python, then finalize locally (late chunks are ignored). */
  function stopGeneration() {
    const g = state.generating;
    if (!g) return;
    Bridge.call('stop_generation', { chat_id: g.chatId, reply_id: g.replyId }).catch(() => {});
    const chat = getChat(g.chatId);
    const msg = findMessage(chat, g.replyId);
    if (msg) {
      if (!msg.content && !msg.thinking) {
        chat.messages.splice(chat.messages.indexOf(msg), 1);
        const node = msgNode(msg.id);
        if (node) node.remove();
      } else {
        msg.status = 'stopped';
        updateMessageEl(msg);
      }
    }
    finishGeneration(g.chatId);
  }

  /** Turn the pending bot message into an error bubble. */
  function failReply(chatId, replyId, error) {
    const chat = getChat(chatId);
    if (!chat) return;
    let msg = findMessage(chat, replyId);
    if (!msg) {
      msg = { id: replyId || uid('err'), ts: Date.now() };
      chat.messages.push(msg);
    }
    Object.assign(msg, { role: 'error', content: String(error || 'Unknown error'), status: 'done', thinking: '' });
    const userMsg = state.generating && findMessage(chat, state.generating.userMsgId);
    if (userMsg) { userMsg.status = 'failed'; updateMessageEl(userMsg); }

    if (chatId === state.activeId) {
      const old = msgNode(msg.id);
      if (old) old.replaceWith(buildMessage(msg, true));
      else appendMessage(chat, msg);
    }
    if (state.generating && state.generating.replyId === replyId) finishGeneration(chatId);
    else { refreshActions(); saveChats(); }
  }

  function finishGeneration(chatId) {
    if (state.generating && state.generating.chatId === chatId) state.generating = null;
    const chat = getChat(chatId);
    if (chat) touchChat(chat);
    saveChats(true);
    renderChatList();
    renderStatus();
    updateComposer();
    if (chatId === state.activeId) refreshActions();
  }

  /** Is this reply still accepting data? (ignores late chunks after Stop) */
  function liveReply(chatId, replyId) {
    const chat = getChat(chatId) || (state.generating && getChat(state.generating.chatId));
    if (!chat) return null;
    const msg = findMessage(chat, replyId);
    if (!msg || msg.role !== 'assistant') return null;
    if (msg.status === 'done' || msg.status === 'stopped') return null;
    return { chat, msg };
  }

  function markDelivered(chat) {
    if (!state.generating || state.generating.chatId !== chat.id) return;
    const u = findMessage(chat, state.generating.userMsgId);
    if (u && u.status !== 'delivered') { u.status = 'delivered'; updateMessageEl(u); }
  }

  /* ======================= 8. PYTHON → JS API ======================= */
  /*
    Python calls these with:
      window.evaluate_js(f"chatbot.appendChunk({json.dumps(chat_id)}, {json.dumps(reply_id)}, {json.dumps(text)})")
    Always json.dumps() every argument so quotes/newlines are escaped.
    Every function returns true if it was applied, false if ignored.
  */
  const api = {
    /** Bot starts answering: switches the "…" bubble to streaming mode, user ticks → ✓✓. */
    startBotMessage(chatId, replyId) {
      let r = liveReply(chatId, replyId);
      if (!r) {
        // Python started a message we don't know about: create it.
        const chat = getChat(chatId);
        if (!chat || findMessage(chat, replyId)) return false;
        const msg = { id: replyId, role: 'assistant', content: '', thinking: '', ts: Date.now(), status: 'streaming' };
        chat.messages.push(msg);
        appendMessage(chat, msg);
        r = { chat, msg };
      }
      r.msg.status = 'streaming';
      markDelivered(r.chat);
      scheduleRender(r.chat, r.msg);
      return true;
    },

    /** Add a piece of the answer text (streaming). */
    appendChunk(chatId, replyId, text) {
      const r = liveReply(chatId, replyId);
      if (!r || text == null) return false;
      if (r.msg.status === 'pending') { r.msg.status = 'streaming'; markDelivered(r.chat); }
      r.msg.content += String(text);
      scheduleRender(r.chat, r.msg);
      saveChats();
      return true;
    },

    /** Add a piece of the model's reasoning (enable_thinking). */
    appendThinking(chatId, replyId, text) {
      const r = liveReply(chatId, replyId);
      if (!r || text == null) return false;
      if (r.msg.status === 'pending') { r.msg.status = 'streaming'; markDelivered(r.chat); }
      r.msg.thinking += String(text);
      scheduleRender(r.chat, r.msg);
      return true;
    },

    /** Answer finished. `meta` is optional (e.g. {tokens: 123}). */
    endBotMessage(chatId, replyId, meta) {
      const r = liveReply(chatId, replyId);
      if (!r) return false;
      r.msg.status = 'done';
      if (meta && typeof meta === 'object') r.msg.meta = meta;
      markDelivered(r.chat);
      updateMessageEl(r.msg);
      finishGeneration(r.chat.id);
      return true;
    },

    /**
     * Whole answer at once (non-streaming).
     * With replyId: fills that pending reply.
     * Without replyId: fills the pending reply of that chat, or pushes a new bot message.
     */
    receiveMessage(chatId, text, replyId) {
      const chat = getChat(chatId) || activeChat();
      if (!chat) return false;
      if (!replyId && state.generating && state.generating.chatId === chat.id) replyId = state.generating.replyId;
      const r = replyId ? liveReply(chat.id, replyId) : null;
      if (r) {
        r.msg.content = String(text ?? '');
        r.msg.status = 'done';
        markDelivered(chat);
        updateMessageEl(r.msg);
        finishGeneration(chat.id);
        return true;
      }
      if (replyId && findMessage(chat, replyId)) return false; // stopped/finished already
      const msg = { id: replyId || uid('msg'), role: 'assistant', content: String(text ?? ''), thinking: '', ts: Date.now(), status: 'done' };
      chat.messages.push(msg);
      touchChat(chat);
      appendMessage(chat, msg);
      saveChats(true);
      renderChatList();
      return true;
    },

    /** Show an error bubble (e.g. API key invalid, timeout). */
    showError(chatId, message, replyId) {
      const chat = getChat(chatId) || activeChat();
      if (!chat) return false;
      if (!replyId && state.generating && state.generating.chatId === chat.id) replyId = state.generating.replyId;
      failReply(chat.id, replyId, message);
      return true;
    },

    /** Override the header status line. setStatus(null) returns to automatic. */
    setStatus(online, text) {
      state.statusOverride = (online == null && text == null) ? null : { online: !!online, text: String(text ?? (online ? STRINGS.online : STRINGS.offline)) };
      renderStatus();
      return true;
    },

    /** Small notification at the bottom of the window. */
    notify(text) { toast(String(text)); return true; },

    /** Python can read the current settings: window.evaluate_js("chatbot.getSettings()") */
    getSettings() { return { ...state.settings }; },

    /** Python can change settings: chatbot.setSettings({"temperature": 0.3}) */
    setSettings(partial) {
      state.settings = sanitizeSettings({ ...state.settings, ...(partial || {}) });
      store(STORAGE.settings, state.settings);
      fillSettingsForm(state.settings);
      return { ...state.settings };
    },

    /** Current chat id and whether something is generating. */
    getState() {
      return { active_chat_id: state.activeId, generating: state.generating ? { ...state.generating } : null };
    }
  };
  window.chatbot = api;

  /* ======================= 9. SETTINGS PANEL ======================= */

  const settingsEl = $('#settings');
  const settingsForm = $('#settingsForm');

  function buildSettingsForm() {
    settingsForm.replaceChildren();
    for (const f of SETTINGS_SCHEMA) {
      const id = 'set_' + f.key;
      const field = el('div', { class: 'field', 'data-key': f.key });
      if (f.type === 'toggle') {
        field.append(el('div', { class: 'field__row' }, [
          el('label', { for: id, text: f.label }),
          el('span', { class: 'switch' }, [el('input', { type: 'checkbox', id, name: f.key }), el('span')])
        ]));
      } else if (f.type === 'range') {
        const value = el('span', { class: 'field__value', id: id + '_val' });
        const range = el('input', { type: 'range', id, name: f.key, min: f.min, max: f.max, step: f.step });
        range.addEventListener('input', () => { value.textContent = Number(range.value).toFixed(decimals(f.step)); });
        field.append(el('div', { class: 'field__row' }, [el('label', { for: id, text: f.label }), value]), range);
      } else if (f.type === 'textarea') {
        field.append(el('label', { for: id, text: f.label }), el('textarea', { id, name: f.key, rows: 4 }));
      } else {
        const attrs = { type: f.type, id, name: f.key };
        if (f.type === 'number') Object.assign(attrs, { min: f.min, max: f.max, step: f.step, inputmode: 'numeric' });
        if (f.nullable) attrs.placeholder = 'random';
        field.append(el('label', { for: id, text: f.label }), el('input', attrs));
      }
      if (f.hint) field.append(el('p', { class: 'field__hint', text: f.hint }));
      settingsForm.append(field);
    }
  }

  function decimals(step) {
    const s = String(step);
    return s.includes('.') ? s.split('.')[1].length : 0;
  }

  function fillSettingsForm(s) {
    for (const f of SETTINGS_SCHEMA) {
      const inp = settingsForm.elements[f.key];
      if (!inp) continue;
      if (f.type === 'toggle') inp.checked = !!s[f.key];
      else inp.value = s[f.key] == null ? '' : s[f.key];
      if (f.type === 'range') $('#set_' + f.key + '_val').textContent = Number(s[f.key]).toFixed(decimals(f.step));
      inp.closest('.field').classList.remove('is-invalid');
    }
  }

  function readSettingsForm() {
    const raw = {};
    let valid = true;
    for (const f of SETTINGS_SCHEMA) {
      const inp = settingsForm.elements[f.key];
      const field = inp.closest('.field');
      field.classList.remove('is-invalid');
      if (f.type === 'toggle') raw[f.key] = inp.checked;
      else if (f.type === 'number') {
        if (inp.value === '' && f.nullable) raw[f.key] = null;
        else if (inp.value === '' || !Number.isFinite(Number(inp.value))) { field.classList.add('is-invalid'); valid = false; }
        else raw[f.key] = Number(inp.value);
      } else raw[f.key] = inp.value;
    }
    return valid ? sanitizeSettings(raw) : null;
  }

  function openSettings() {
    fillSettingsForm(state.settings);
    settingsEl.classList.add('is-open');
    settingsEl.setAttribute('aria-hidden', 'false');
    showOverlay();
    setTimeout(() => { const f = settingsForm.querySelector('input,textarea'); if (f) f.focus(); }, 300);
  }

  function closeSettings() {
    settingsEl.classList.remove('is-open');
    settingsEl.setAttribute('aria-hidden', 'true');
    hideOverlayIfIdle();
  }

  async function saveSettings() {
    const next = readSettingsForm();
    if (!next) { toast('Please fix the highlighted fields'); return; }
    state.settings = next;
    store(STORAGE.settings, next);
    fillSettingsForm(next); // shows clamped values
    try { await Bridge.call('update_settings', { ...next }); }
    catch (e) { toast('Python: ' + e.message); }
    toast(STRINGS.settingsSaved);
    closeSettings();
  }

  function resetSettings() {
    fillSettingsForm(DEFAULT_SETTINGS);
    toast(STRINGS.settingsReset);
  }

  /* ======================= 10. MODAL, TOASTS, THEME, SIDEBAR ======================= */

  const overlay = $('#overlay');
  const sidebar = $('#sidebar');

  function showOverlay() { overlay.hidden = false; }
  function hideOverlayIfIdle() {
    if (!settingsEl.classList.contains('is-open') && !sidebar.classList.contains('is-open')) overlay.hidden = true;
  }
  function openSidebar() { sidebar.classList.add('is-open'); showOverlay(); }
  function closeSidebar() { sidebar.classList.remove('is-open'); hideOverlayIfIdle(); }

  const modal = $('#modal');
  const modalInput = $('#modalInput');
  let modalResolve = null;

  /** Promise-based modal. Resolves with input value / true, or null on cancel. */
  function openModal({ title, text, input: initial, ok }) {
    if (modalResolve) closeModal(null);
    $('#modalTitle').textContent = title;
    $('#modalText').textContent = text || '';
    $('#modalOk').textContent = ok || 'OK';
    const hasInput = initial !== undefined;
    modalInput.hidden = !hasInput;
    modalInput.value = hasInput ? initial : '';
    modal.hidden = false;
    setTimeout(() => (hasInput ? (modalInput.focus(), modalInput.select()) : $('#modalOk').focus()), 30);
    return new Promise(res => { modalResolve = res; });
  }

  function closeModal(value) {
    modal.hidden = true;
    const r = modalResolve;
    modalResolve = null;
    if (r) r(value);
  }

  const toastsEl = $('#toasts');
  function toast(text, ms = 2200) {
    const t = el('div', { class: 'toast', text });
    toastsEl.append(t);
    while (toastsEl.children.length > 3) toastsEl.firstChild.remove();
    setTimeout(() => {
      t.classList.add('is-leaving');
      t.addEventListener('animationend', () => t.remove(), { once: true });
      setTimeout(() => t.remove(), 400); // safety if animations are disabled
    }, ms);
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    $('#themeLabel').textContent = theme === 'dark' ? STRINGS.lightMode : STRINGS.darkMode;
    store(STORAGE.theme, theme);
  }
  function toggleTheme() {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  }

  /* ======================= 11. EVENTS & INIT ======================= */

  function wireEvents() {
    $('#composer').addEventListener('submit', e => {
      e.preventDefault();
      if (state.generating) stopGeneration();
      else sendMessage(input.value);
    });

    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!state.generating) sendMessage(input.value);
        else toast(STRINGS.busy);
      }
    });
    input.addEventListener('input', () => { autoGrow(); updateComposer(); });

    $('#newChatBtn').addEventListener('click', newChat);
    $('#renameBtn').addEventListener('click', () => state.activeId && renameChat(state.activeId));
    $('#deleteBtn').addEventListener('click', () => state.activeId && deleteChat(state.activeId));
    $('#themeBtn').addEventListener('click', toggleTheme);
    $('#settingsBtn').addEventListener('click', () => { closeSidebar(); openSettings(); });
    $('#closeSettingsBtn').addEventListener('click', closeSettings);
    $('#saveSettingsBtn').addEventListener('click', saveSettings);
    $('#resetSettingsBtn').addEventListener('click', resetSettings);
    settingsForm.addEventListener('submit', e => { e.preventDefault(); saveSettings(); });
    $('#menuBtn').addEventListener('click', openSidebar);
    overlay.addEventListener('click', () => { closeSettings(); closeSidebar(); });

    $('#modalForm').addEventListener('submit', e => {
      e.preventDefault();
      closeModal(modalInput.hidden ? true : modalInput.value);
    });
    $('#modalCancel').addEventListener('click', () => closeModal(null));
    modal.addEventListener('click', e => { if (e.target === modal) closeModal(null); });

    messagesEl.addEventListener('scroll', () => {
      jumpBtn.hidden = isNearBottom();
    }, { passive: true });
    jumpBtn.addEventListener('click', () => scrollToBottom(true));

    // Delegated clicks inside messages: code copy buttons, external links, thinking toggles
    messagesEl.addEventListener('click', async e => {
      const copyBtn = e.target.closest('.code__copy');
      if (copyBtn) {
        const code = copyBtn.closest('.code').querySelector('code').textContent;
        if (await copyText(code)) flashLabel(copyBtn, STRINGS.copied);
        return;
      }
      const link = e.target.closest('a[data-external]');
      if (link) {
        // Never navigate the webview away from the app
        e.preventDefault();
        const url = link.getAttribute('href');
        if (Bridge.has('open_url')) Bridge.call('open_url', { url }).catch(err => toast(err.message));
        else window.open(url, '_blank', 'noopener');
        return;
      }
      const summary = e.target.closest('.thinking summary');
      if (summary) summary.parentElement.dataset.userToggled = '1';
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (!modal.hidden) closeModal(null);
        else if (settingsEl.classList.contains('is-open')) closeSettings();
        else if (sidebar.classList.contains('is-open')) closeSidebar();
        else if (state.generating) stopGeneration();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        newChat();
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        openSettings();
      }
    });

    // Flush pending (debounced) saves when the window closes or reloads
    window.addEventListener('pagehide', () => saveChats(true));
    window.addEventListener('beforeunload', () => saveChats(true));

    // Refresh relative labels ("Today", times in the list) every minute
    setInterval(renderChatList, 60000);

    Bridge.onModeChange(() => renderStatus());
  }

  function restore() {
    state.settings = sanitizeSettings(load(STORAGE.settings, null));
    const chats = load(STORAGE.chats, []);
    state.chats = Array.isArray(chats) ? chats.filter(c => c && c.id && Array.isArray(c.messages)) : [];

    // Anything left "in progress" from a previous run can never finish now.
    // An empty reply becomes an error bubble so the user gets a Retry button.
    for (const chat of state.chats) {
      for (const m of chat.messages) {
        if (m.role !== 'assistant' || (m.status !== 'pending' && m.status !== 'streaming')) continue;
        if (m.content || m.thinking) m.status = 'stopped';
        else Object.assign(m, { role: 'error', status: 'done', content: 'Interrupted: the app was closed before the answer arrived.' });
      }
      for (const m of chat.messages) {
        if (m.role === 'user' && m.status === 'sending') m.status = 'failed';
      }
    }
    state.chats.sort((a, b) => b.updatedAt - a.updatedAt);

    const active = load(STORAGE.active, null);
    state.activeId = getChat(active) ? active : (state.chats[0] || createChat()).id;
    applyTheme(load(STORAGE.theme, 'dark') === 'light' ? 'light' : 'dark');
  }

  function init() {
    buildSettingsForm();
    restore();
    wireEvents();
    renderChatList();
    renderMessages();
    updateComposer();
    input.focus();

    Bridge.ready().then(mode => {
      renderStatus();
      if (mode === 'offline') return;
      // Let Python know the UI is up and give it the current settings.
      Bridge.call('on_ready', { settings: { ...state.settings }, active_chat_id: state.activeId }).catch(() => {});
    });
  }

  init();
})();
