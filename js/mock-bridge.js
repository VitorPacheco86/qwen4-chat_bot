/* =========================================================
   mock-bridge.js — fake Python backend (DEVELOPMENT ONLY)
   ---------------------------------------------------------
   Used only when the page is opened outside pywebview.
   It answers with the same calls your real Python will make,
   sent as JS strings through eval(), exactly like
   window.evaluate_js() does in pywebview.

   Special inputs to test edge cases:
     /error  -> backend reports an error through chatbot.showError
     /fail   -> send_message itself rejects (Python raised)
     /sync   -> answer returned directly as {ok, reply}
     /push   -> backend pushes an unsolicited message later
   ========================================================= */
(function () {
  'use strict';

  function js(fn, ...args) {
    // What Python would do: window.evaluate_js(f"chatbot.{fn}({json.dumps(a)}, ...)")
    const code = `chatbot.${fn}(${args.map(a => JSON.stringify(a)).join(', ')})`;
    return window.eval(code);
  }

  function sampleAnswer(text, settings) {
    return [
      `You said: **${text.replace(/\*/g, '')}**`,
      '',
      'This is the *mock* backend. Here is what Python would receive:',
      '',
      `- model: \`${settings.model}\``,
      `- temperature: \`${settings.temperature}\``,
      `- max_tokens: \`${settings.max_tokens}\``,
      '',
      '```python',
      'def hello(name: str) -> str:',
      '    return f"Hello, {name}! <b>not bold</b>"',
      '```',
      '',
      '> Links open via `open_url`: [pywebview docs](https://pywebview.flowrl.com)'
    ].join('\n');
  }

  function create() {
    const timers = new Map();  // reply_id -> [timeout ids]

    function schedule(replyId, ms, fn) {
      const id = setTimeout(fn, ms);
      if (!timers.has(replyId)) timers.set(replyId, []);
      timers.get(replyId).push(id);
    }

    return {
      async send_message(p) {
        console.log('[mock] send_message', p);
        const { chat_id, reply_id, text, settings } = p;

        if (text.trim() === '/fail') throw new Error('Mock: Python raised an exception');
        if (text.trim() === '/sync') return { ok: true, reply: 'Synchronous answer returned directly from `send_message`.' };
        if (text.trim() === '/error') {
          schedule(reply_id, 700, () => js('showError', chat_id, 'Mock: Qwen API returned 401 Unauthorized', reply_id));
          return { ok: true };
        }
        if (text.trim() === '/push') {
          setTimeout(() => js('receiveMessage', chat_id, 'Unsolicited message pushed by Python 👋'), 2500);
          schedule(reply_id, 400, () => js('receiveMessage', chat_id, 'OK, I will push a message in ~2 seconds.', reply_id));
          return { ok: true };
        }

        const answer = sampleAnswer(text, settings);
        let t = 500;

        if (settings.enable_thinking) {
          schedule(reply_id, t, () => js('startBotMessage', chat_id, reply_id));
          const thought = 'The user wants a reply. Let me think step by step about it…';
          for (const word of thought.split(/(?<= )/)) {
            t += 40;
            schedule(reply_id, t, () => js('appendThinking', chat_id, reply_id, word));
          }
        }

        if (settings.stream) {
          schedule(reply_id, t += 300, () => js('startBotMessage', chat_id, reply_id));
          for (const piece of answer.match(/[\s\S]{1,6}/g)) {
            t += 25;
            schedule(reply_id, t, () => js('appendChunk', chat_id, reply_id, piece));
          }
          schedule(reply_id, t + 50, () => {
            js('endBotMessage', chat_id, reply_id, { tokens: answer.length });
            timers.delete(reply_id);
          });
        } else {
          schedule(reply_id, t + 1200, () => {
            js('receiveMessage', chat_id, answer, reply_id);
            timers.delete(reply_id);
          });
        }
        return { ok: true };
      },

      async stop_generation(p) {
        console.log('[mock] stop_generation', p);
        (timers.get(p.reply_id) || []).forEach(clearTimeout);
        timers.delete(p.reply_id);
        return { ok: true };
      },

      async update_settings(s) {
        console.log('[mock] update_settings', s);
        return { ok: true };
      },

      async delete_chat(p) {
        console.log('[mock] delete_chat', p);
        return { ok: true };
      },

      async open_url(p) {
        window.open(p.url, '_blank', 'noopener');
        return { ok: true };
      },

      async on_ready(p) {
        console.log('[mock] on_ready', p);
        return { ok: true };
      }
    };
  }

  window.MockPython = { create };
})();
