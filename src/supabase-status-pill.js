// Golf Paper Craft — Supabase Sync Status Pill
// Injects a small status indicator into the editor-shell topbar.
// Depends on window.GPC_FIREBASE_READY being resolved by supabase-sync.js.
// Load as <script defer src="..."> (NOT type=module).

(function () {
  'use strict';

  var STYLE = [
    '#gpc-sb-pill {',
    '  display: inline-flex; align-items: center; gap: 5px;',
    '  font-size: 11px; font-family: inherit;',
    '  padding: 3px 8px; border-radius: 10px;',
    '  background: rgba(255,255,255,0.07);',
    '  border: 1px solid rgba(255,255,255,0.12);',
    '  color: #b0bec5; cursor: default; user-select: none;',
    '  transition: background 0.2s, color 0.2s;',
    '  margin-left: 6px; white-space: nowrap;',
    '}',
    '#gpc-sb-pill.synced  { color: #69f0ae; border-color: #69f0ae44; }',
    '#gpc-sb-pill.syncing { color: #ffd740; border-color: #ffd74044; }',
    '#gpc-sb-pill.offline { color: #ff5252; border-color: #ff525244; }',
    '#gpc-sb-pill .sb-dot { width:7px; height:7px; border-radius:50%; background:currentColor; flex-shrink:0; }',
    '#gpc-sb-sync-btn { background:none; border:none; cursor:pointer; font-size:11px; padding:0 2px; color:inherit; line-height:1; }',
    '#gpc-sb-sync-btn:disabled { opacity: 0.5; cursor: not-allowed; }',
  ].join('\n');

  function _injectStyle() {
    var el = document.createElement('style');
    el.textContent = STYLE;
    document.head.appendChild(el);
  }

  function _createPill() {
    var pill = document.createElement('span');
    pill.id = 'gpc-sb-pill';
    pill.innerHTML = '<span class="sb-dot"></span><span class="sb-label">Cloud</span><button id="gpc-sb-sync-btn" title="Sync now">&#x21BB;</button>';
    return pill;
  }

  function _setState(pill, state) {
    pill.classList.remove('synced', 'syncing', 'offline');
    var label = pill.querySelector('.sb-label');
    if (state === 'online') {
      pill.classList.add('synced');
      label.textContent = 'Synced';
    } else if (state === 'syncing') {
      pill.classList.add('syncing');
      label.textContent = 'Syncing…';
    } else {
      pill.classList.add('offline');
      label.textContent = 'Offline';
    }
  }

  function _doMount(gpcFb) {
    if (document.getElementById('gpc-sb-pill')) return;
    _injectStyle();
    var pill = _createPill();

    var target = document.querySelector('.es-topbar') ||
                 document.getElementById('editor-shell-topbar') ||
                 document.querySelector('.shell-topbar');
    if (target) {
      target.appendChild(pill);
    } else {
      pill.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:9999;';
      document.body.appendChild(pill);
    }

    _setState(pill, gpcFb.syncStatus.state);

    gpcFb.onStatusChange(function (status) {
      _setState(pill, status.state);
    });

    var btn = document.getElementById('gpc-sb-sync-btn');
    if (btn) {
      btn.addEventListener('click', function () {
        if (!gpcFb.syncNow) return;
        btn.disabled = true;
        gpcFb.syncNow().finally(function () {
          btn.disabled = false;
        });
      });
    }
  }

  function _mountPill(gpcFb) {
    if (document.querySelector('.es-topbar')) {
      _doMount(gpcFb);
      return;
    }
    var obs = new MutationObserver(function () {
      if (document.querySelector('.es-topbar') && !document.getElementById('gpc-sb-pill')) {
        _doMount(gpcFb);
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(function () {
      if (!document.getElementById('gpc-sb-pill')) {
        obs.disconnect();
        _doMount(gpcFb);
      }
    }, 15000);
  }

  function _init() {
    var ready = window.GPC_FIREBASE_READY;
    if (!ready) {
      var _retries = 0;
      var _retry = setInterval(function () {
        _retries++;
        if (window.GPC_FIREBASE_READY) {
          clearInterval(_retry);
          _init();
        } else if (_retries > 60) {
          clearInterval(_retry);
          console.warn('[GPC_SB_PILL] GPC_FIREBASE_READY never resolved');
        }
      }, 200);
      return;
    }
    ready.then(function (gpcFb) {
      _mountPill(gpcFb);
    }).catch(function (e) {
      console.warn('[GPC_SB_PILL] init failed', e);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _init);
  } else {
    _init();
  }
})();
