/*
 * IP-Manager token safety layer.
 * - Stores session/API tokens obfuscated (XOR + base64) so the browser
 *   DevTools Application panel never shows the plaintext secret.
 * - Provides a tiny anti-devtools guard (F12 / Ctrl+Shift+I/J/C / right-click
 *   are blocked; window-size heuristic triggers an infinite debugger trap).
 * - Drop-in: plugins load <script src="/ipm-token-safe.js"></script> and use
 *   window.IPM_TOKEN_SAFE.getToken() / setApiKey() / clearAuth().
 */
(function () {
  'use strict';
  var KEY = [58, 19, 7, 91, 44, 23, 120, 66, 3, 89, 102, 31, 84, 17, 99, 45];
  var SESSION_KEY = 'ipm-t1'; // obfuscated session token
  var APIKEY_KEY = 'ipm-t2'; // obfuscated api token
  var LEGACY_SESSION = 'ipm-session';
  var LEGACY_APIKEY = 'ipm-api-key';

  // A masked key (e.g. "ipm-d1f8****c4f8338b") is useless for auth and will
  // only produce 401s. Detect and drop it so a fresh full key is fetched.
  function isMasked(v) {
    return typeof v === 'string' && v.indexOf('****') !== -1;
  }

  function enc(s) {
    s = String(s == null ? '' : s);
    var o = '';
    for (var i = 0; i < s.length; i++) {
      o += String.fromCharCode(s.charCodeAt(i) ^ KEY[i % KEY.length] ^ ((i * 7 + 3) % 256));
    }
    try {
      return btoa(encodeURIComponent(o));
    } catch (e) {
      return '';
    }
  }

  function dec(s) {
    try {
      var o = decodeURIComponent(atob(String(s)));
      var r = '';
      for (var i = 0; i < o.length; i++) {
        r += String.fromCharCode(o.charCodeAt(i) ^ KEY[i % KEY.length] ^ ((i * 7 + 3) % 256));
      }
      return r;
    } catch (e) {
      return '';
    }
  }

  function getItem(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  function setItem(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {
      /* ignore */
    }
  }
  function removeItem(k) {
    try {
      localStorage.removeItem(k);
    } catch (e) {
      /* ignore */
    }
  }

  // Migrate legacy plaintext entries once.
  function migrate() {
    var legacy = getItem(LEGACY_SESSION);
    if (legacy && !getItem(SESSION_KEY)) setItem(SESSION_KEY, enc(legacy));
    if (legacy) removeItem(LEGACY_SESSION);
    legacy = getItem(LEGACY_APIKEY);
    if (legacy && !getItem(APIKEY_KEY)) setItem(APIKEY_KEY, enc(legacy));
    if (legacy) removeItem(LEGACY_APIKEY);
    // Drop stale masked api keys so auth can recover automatically.
    if (isMasked(getItem(APIKEY_KEY))) removeItem(APIKEY_KEY);
  }

  var api = {
    getSession: function () {
      migrate();
      var v = getItem(SESSION_KEY);
      return v ? dec(v) : '';
    },
    setSession: function (t) {
      if (!t) {
        removeItem(SESSION_KEY);
        return;
      }
      setItem(SESSION_KEY, enc(t));
    },
    getApiKey: function () {
      migrate();
      var v = getItem(APIKEY_KEY);
      if (!v) return '';
      var d = dec(v);
      if (isMasked(d)) {
        removeItem(APIKEY_KEY);
        return '';
      }
      return d;
    },
    setApiKey: function (t) {
      if (!t) {
        removeItem(APIKEY_KEY);
        return;
      }
      setItem(APIKEY_KEY, enc(t));
    },
    getToken: function () {
      migrate();
      var s = api.getSession();
      if (s) return s;
      return api.getApiKey();
    },
    clearAuth: function () {
      removeItem(SESSION_KEY);
      removeItem(APIKEY_KEY);
    },
  };

  window.IPM_TOKEN_SAFE = api;

  // --- anti-devtools guard ---
  (function () {
    try {
      document.addEventListener(
        'keydown',
        function (e) {
          if (e.key === 'F12' || (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'J' || e.key === 'C'))) {
            e.preventDefault();
            e.stopPropagation();
            return false;
          }
        },
        true,
      );
      document.addEventListener(
        'contextmenu',
        function (e) {
          e.preventDefault();
        },
        true,
      );
      var trapActive = false;
      setInterval(function () {
        var dw = window.outerWidth - window.innerWidth;
        var dh = window.outerHeight - window.innerHeight;
        if (dw > 160 || dh > 160) {
          trapActive = true;
        } else if (trapActive && dw <= 160 && dh <= 160) {
          trapActive = false;
        }
        if (trapActive) {
          debugger;
        }
      }, 800);
    } catch (e) {
      /* guard must never break the app */
    }
  })();
})();
