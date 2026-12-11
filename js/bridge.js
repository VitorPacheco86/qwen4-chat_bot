/* =========================================================
   bridge.js — JS → Python communication layer
   ---------------------------------------------------------
   Inside pywebview, every method of the Python `js_api` object
   is exposed as window.pywebview.api.<method>(...) and returns a
   Promise. This file waits for that API to be ready and gives the
   app one safe entry point: Bridge.call(method, payload).

   Outside pywebview (a normal browser), it falls back to
   window.MockPython (js/mock-bridge.js) after READY_TIMEOUT ms,
   so the UI can be developed and tested without Python.

   Python → JS goes the other way: Python runs
   window.evaluate_js("chatbot.appendChunk(...)"). Those functions
   live in app.js (window.chatbot).
   ========================================================= */
(function () {
  'use strict';

  const READY_TIMEOUT = 2000;          // ms to wait for pywebview before using the mock
  const OPTIONAL = new Set([           // methods the backend may leave out
    'stop_generation', 'update_settings', 'delete_chat', 'open_url', 'on_ready'
  ]);

  let api = null;
  let mode = 'connecting';             // 'connecting' | 'pywebview' | 'mock' | 'offline'
  const listeners = [];

  function hasRealApi() {
    return !!(window.pywebview && window.pywebview.api &&
              typeof window.pywebview.api.send_message === 'function');
  }

  function setMode(next, nextApi) {
    api = nextApi;
    mode = next;
    listeners.forEach(fn => { try { fn(mode); } catch (e) { console.error(e); } });
  }

  let resolveReady;
  const ready = new Promise(res => { resolveReady = res; });

  function useReal() {
    if (mode === 'pywebview') return;
    const wasMock = mode === 'mock';
    setMode('pywebview', window.pywebview.api);
    resolveReady(mode);
    if (wasMock) console.warn('[bridge] pywebview became ready late; switched from mock to Python.');
  }

  // pywebview fires this event once window.pywebview.api is populated.
  window.addEventListener('pywebviewready', () => { if (hasRealApi()) useReal(); });

  if (hasRealApi()) {
    useReal();
  } else {
    setTimeout(() => {
      if (mode !== 'connecting') return;
      if (hasRealApi()) return useReal();
      if (window.MockPython) {
        setMode('mock', window.MockPython.create());
      } else {
        setMode('offline', null);
      }
      resolveReady(mode);
    }, READY_TIMEOUT);
  }

  /** Turn whatever pywebview rejects with into a readable message. */
  function errorMessage(err) {
    if (!err) return 'Unknown error';
    if (typeof err === 'string') return err;
    if (err.message) return err.message;
    try { return JSON.stringify(err); } catch (_) { return String(err); }
  }

  const Bridge = {
    /** Resolves with the mode once a backend (real or mock) is chosen. */
    ready: () => ready,

    /** Current mode: 'connecting' | 'pywebview' | 'mock' | 'offline'. */
    get mode() { return mode; },

    /** Subscribe to mode changes. */
    onModeChange(fn) { listeners.push(fn); },

    /** True if the backend exposes this method. */
    has(method) { return !!(api && typeof api[method] === 'function'); },

    /**
     * Call a Python method with one payload object.
     * Optional methods that are missing resolve to undefined;
     * required ones throw a clear error.
     */
    async call(method, payload) {
      await ready;
      if (!api) throw new Error('Python backend not available');
      const fn = api[method];
      if (typeof fn !== 'function') {
        if (OPTIONAL.has(method)) return undefined;
        throw new Error(`Python method "${method}" is not defined in js_api`);
      }
      try {
        return payload === undefined ? await fn() : await fn(payload);
      } catch (err) {
        throw new Error(errorMessage(err));
      }
    }
  };

  window.Bridge = Bridge;
})();
