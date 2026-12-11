# Front-end ↔ Python contract

The front-end only talks to Python through **pywebview**. It never calls FastAPI
or Qwen directly. Your Python side receives the calls below and does the HTTP work.

```
index.html
css/style.css
js/mock-bridge.js   fake backend, used only when opened outside pywebview
js/bridge.js        JS → Python (window.pywebview.api)
js/app.js           UI + Python → JS functions (window.chatbot)
```

---

## 1. JS → Python  (methods of your `js_api` class)

Every method receives **one argument: a dict**. Return a dict (or nothing).

| Method | Required | Payload | Expected return |
|---|---|---|---|
| `send_message` | **yes** | see below | `{"ok": True}` → you will answer via `chatbot.*`<br>`{"ok": True, "reply": "text"}` → full answer returned directly<br>`{"ok": False, "error": "msg"}` → shows an error bubble<br>raising an exception also shows an error bubble |
| `stop_generation` | no | `{"chat_id", "reply_id"}` | anything; stop sending chunks for that `reply_id` |
| `update_settings` | no | the settings dict (below) | anything |
| `delete_chat` | no | `{"chat_id"}` | anything; forget that conversation's server-side state |
| `open_url` | no | `{"url"}` | anything; open in the system browser (`webbrowser.open`). If missing, JS uses `window.open` |
| `on_ready` | no | `{"settings", "active_chat_id"}` | anything; called once when the UI has loaded |

**Important:** pywebview runs each call in its own thread, but `send_message`
should return quickly. Start the Qwen request in a background thread and stream
the answer back with `evaluate_js`; otherwise the **Stop** button cannot reach you
while the request is still running.

### `send_message` payload

```json
{
  "chat_id":    "chat_lx2k…",
  "message_id": "msg_lx2k…",
  "reply_id":   "reply_lx2k…",
  "text":       "the user's new message",
  "history":    [{"role": "user", "content": "…"}, {"role": "assistant", "content": "…"}],
  "settings":   { …see below… },
  "regenerate": false
}
```

* `history` holds the messages **before** `text`, oldest first. It is already cut
  to `settings.context_messages` and leaves out errors and failed messages.
  Build the API messages as: `system_prompt` → `history` → `{"role":"user","content":text}`.
* `regenerate: true` means the user clicked Regenerate or Retry: the same `text`
  is sent again with a new `reply_id`.

### Settings dict

```json
{
  "model": "qwen4",
  "system_prompt": "You are a helpful assistant.",
  "temperature": 0.7,          // 0 – 2
  "top_p": 0.8,                // 0 – 1
  "top_k": 20,                 // 0 – 200 (0 = off)
  "max_tokens": 2048,          // 1 – 32768
  "presence_penalty": 0,       // -2 – 2
  "repetition_penalty": 1.05,  // 1 – 2
  "seed": null,                // int or null (random)
  "enable_thinking": false,
  "stream": true,
  "context_messages": 20       // 0 – 200
}
```

---

## 2. Python → JS  (`window.evaluate_js("chatbot.<fn>(...)")`)

Always pass every argument through `json.dumps(...)` so quotes and newlines are escaped.
Each function returns `true` if it was applied and `false` if it was ignored
(for example, a chunk that arrives after the user pressed Stop).

| Function | When to call it |
|---|---|
| `startBotMessage(chat_id, reply_id)` | first token arrived (optional; `appendChunk` does this too). Ticks become ✓✓ |
| `appendThinking(chat_id, reply_id, text)` | reasoning token (`enable_thinking`) |
| `appendChunk(chat_id, reply_id, text)` | answer token (streaming) |
| `endBotMessage(chat_id, reply_id, meta?)` | stream finished. `meta` is optional, e.g. `{"tokens": 321}` |
| `receiveMessage(chat_id, text, reply_id?)` | whole answer at once (non-streaming). With no `reply_id`: fills the chat's pending answer, or **pushes a new bot message** if nothing is pending |
| `showError(chat_id, message, reply_id?)` | API error, timeout, bad key… Shows a bubble with a **Retry** button |
| `setStatus(online, text)` | change the header status, e.g. `setStatus(false, "No internet")`. `setStatus(null, null)` resets it |
| `notify(text)` | small toast message |
| `getSettings()` | returns the current settings (the return value of `evaluate_js`) |
| `setSettings(partial_dict)` | changes settings from Python; values are validated and clamped |
| `getState()` | `{"active_chat_id", "generating": {"chatId","replyId","userMsgId"} or null}` |

Streaming sequence for one answer:

```
send_message(payload)  → return {"ok": True}
   (thread) chatbot.startBotMessage(chat_id, reply_id)
            chatbot.appendThinking(...)   × n    (only if enable_thinking)
            chatbot.appendChunk(...)      × n
            chatbot.endBotMessage(chat_id, reply_id)
   on failure: chatbot.showError(chat_id, "message", reply_id)
```

Example call (shape only):

```python
window.evaluate_js(f"chatbot.appendChunk({json.dumps(chat_id)}, {json.dumps(reply_id)}, {json.dumps(token)})")
```

---

## 3. Testing without Python

Open `index.html` in a normal browser. After 2 s with no pywebview, the mock
backend takes over (the header shows *Demo mode*). These inputs test edge cases:

| Type | Result |
|---|---|
| any text | streamed Markdown answer (or a full answer if *Stream* is off) |
| `/error` | backend calls `showError` |
| `/fail` | `send_message` raises |
| `/sync` | answer returned directly as `{"ok": True, "reply": …}` |
| `/push` | Python pushes an unrequested message 2 s later |

The mock never runs inside pywebview: `bridge.js` uses `window.pywebview.api`
as soon as it is available.

## Keyboard

`Enter` send · `Shift+Enter` new line · `Esc` close panel / stop generating ·
`Ctrl+N` new chat · `Ctrl+,` settings · double-click a chat to rename it
