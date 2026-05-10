// Golf Paper Craft — Supabase Sync
// ES module. Drop-in replacement for gpc-firebase-sync.
// Exposes window.GPC_FIREBASE (same namespace) for zero-change adoption.
// Backend: Supabase Postgres kv_state table + Realtime.
//
// Usage (in HTML):
//   <script>
//     window.GPC_SUPABASE_NAMESPACE = {
//       url: 'https://YOUR_PROJECT.supabase.co',
//       anonKey: 'YOUR_ANON_KEY'
//     };
//   </script>
//   <script type="module" src="./lib/supabase-sync/src/supabase-sync.js?v=1"></script>
//
// Then in any other script: await window.GPC_FIREBASE_READY  (Promise)
//                            window.GPC_FIREBASE.pullState(key)
//                            window.GPC_FIREBASE.pushState(key, value)
//                            window.GPC_FIREBASE.watchState(key, callback)
//                            window.GPC_FIREBASE.syncNow()

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const NAMESPACE = window.GPC_SUPABASE_NAMESPACE || null;
if (!NAMESPACE || !NAMESPACE.url || !NAMESPACE.anonKey) {
  console.warn('[GPC_SUPABASE] window.GPC_SUPABASE_NAMESPACE not configured. Set { url, anonKey } before loading this module.');
}

const supabase = NAMESPACE
  ? createClient(NAMESPACE.url, NAMESPACE.anonKey)
  : createClient('https://placeholder.supabase.co', 'placeholder-anon-key');

const TABLE = 'kv_state';
// Default workspace ID — the single workspace used by the solo-dev GPC project.
const WORKSPACE_ID = (NAMESPACE && NAMESPACE.workspaceId) || '00000000-0000-0000-0000-000000000001';
// Timestamp mirror key prefix — stores updated_at of the last known Supabase
// value so we can skip stale echoes from watchState.
const TS_PREFIX = 'gpc_sb_ts_';

// Capture original setItem BEFORE any interceptor is installed.
const _origSetItem = localStorage.setItem.bind(localStorage);

// -- Status ------------------------------------------------------------------
const _statusListeners = [];
const syncStatus = {
  state: navigator.onLine ? 'online' : 'offline',
  pendingKeys: new Set(),
};
function _setStatus(state) {
  if (syncStatus.state === state) return;
  syncStatus.state = state;
  _statusListeners.forEach((fn) => { try { fn(syncStatus); } catch (_) {} });
}
window.addEventListener('online', () => {
  if (syncStatus.pendingKeys.size === 0) _setStatus('online');
});
window.addEventListener('offline', () => _setStatus('offline'));

// -- Helpers -----------------------------------------------------------------
// All timestamps stored and compared as millisecond epoch numbers.
// Supabase returns updated_at as ISO-8601 string — convert on the way in.
function _toMs(ts) {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  const n = Number(ts);
  if (!isNaN(n)) return n;
  // ISO string e.g. "2026-05-08T10:00:00.123Z"
  return new Date(ts).getTime() || 0;
}
function _localTs(key) {
  return Number(localStorage.getItem(TS_PREFIX + key) || 0);
}
function _storeLocalTs(key, ts) {
  _origSetItem(TS_PREFIX + key, String(_toMs(ts)));
}
function _localValue(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; }
}

// -- Echo prevention ---------------------------------------------------------
const _ownPushTs = new Map(); // key -> lastPushedTs (number)
function _markOwnPush(key, ts) {
  _ownPushTs.set(key, ts);
}
function _isOwnEcho(key, ts) {
  const last = _ownPushTs.get(key);
  if (last === undefined) return false;
  const tsMs = _toMs(ts);
  if (tsMs === last) return true;
  if (tsMs > last) _ownPushTs.delete(key);
  return false;
}

// -- Core API ----------------------------------------------------------------

/**
 * Pull value from Supabase. Supabase wins if its updated_at is newer than our
 * local mirror timestamp, otherwise local wins.
 */
async function pullState(key) {
  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select('value, updated_at')
      .eq('workspace_id', WORKSPACE_ID)
      .eq('key', key)
      .single();
    if (!error && data) {
      const { value, updated_at } = data;
      const updatedAtMs = _toMs(updated_at);
      const localTs = _localTs(key);
      if (updatedAtMs > localTs) {
        _origSetItem(key, JSON.stringify(value));
        _storeLocalTs(key, updatedAtMs);
        return value;
      }
    }
  } catch (e) {
    console.warn('[GPC_SUPABASE] pullState failed for', key, e);
  }
  return _localValue(key);
}

/**
 * Push value to both Supabase and localStorage.
 */
async function pushState(key, value) {
  const updatedAt = Date.now();
  _origSetItem(key, JSON.stringify(value));
  _storeLocalTs(key, updatedAt);
  _markOwnPush(key, updatedAt);
  syncStatus.pendingKeys.add(key);
  _setStatus('syncing');
  try {
    const { error } = await supabase
      .from(TABLE)
      .upsert(
        { workspace_id: WORKSPACE_ID, key, value, updated_at: new Date(updatedAt).toISOString() },
        { onConflict: 'workspace_id,key' }
      );
    if (error) throw error;
    syncStatus.pendingKeys.delete(key);
    if (syncStatus.pendingKeys.size === 0) _setStatus(navigator.onLine ? 'online' : 'offline');
  } catch (e) {
    console.warn('[GPC_SUPABASE] pushState failed (kept local) for', key, e);
    syncStatus.pendingKeys.delete(key);
    if (syncStatus.pendingKeys.size === 0) _setStatus(navigator.onLine ? 'online' : 'offline');
  }
}

// -- Sanitizer hooks ---------------------------------------------------------
const _sanitizers = new Map();
function registerSanitizer(key, fn) {
  _sanitizers.set(key, fn);
}

// -- Per-key channel registry (single channel, multiple subscribers) ---------
// Ensures that calling watchState(key, cb) multiple times from the same page
// does NOT create duplicate Supabase channels (which Realtime rejects after
// the first subscribe() call for a given channel name).
const _channels = new Map();   // key -> { channel, subs: Set<fn> }

function _ensureChannel(key) {
  if (_channels.has(key)) return _channels.get(key);

  const entry = { channel: null, subs: new Set() };

  const channel = supabase
    .channel('kv_state_' + key)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: TABLE, filter: 'key=eq.' + key + '&workspace_id=eq.' + WORKSPACE_ID },
      (payload) => {
        const row = payload.new;
        if (!row) return;
        const { value, updated_at } = row;
        const updatedAtMs = _toMs(updated_at);
        const localTs = _localTs(key);
        if (updatedAtMs > localTs && !_isOwnEcho(key, updatedAtMs)) {
          const sanitized = _sanitizers.has(key) ? _sanitizers.get(key)(value) : value;
          _origSetItem(key, JSON.stringify(sanitized));
          _storeLocalTs(key, updatedAtMs);
          entry.subs.forEach((cb) => { try { cb(sanitized); } catch (e) { console.warn('[GPC_SUPABASE] watchState callback error', e); } });
          if (sanitized !== value) {
            (async () => { try { await pushState(key, sanitized); } catch (_) {} })();
          }
        }
      }
    )
    .subscribe();

  entry.channel = channel;
  _channels.set(key, entry);
  return entry;
}

/**
 * Subscribe to live Supabase Realtime changes for key.
 * Multiple calls for the same key share a single Realtime channel.
 * callback(value) called only when updated_at is strictly newer than local AND
 * not an echo of our own push.
 * Returns an unsubscribe function.
 */
function watchState(key, callback) {
  const entry = _ensureChannel(key);
  entry.subs.add(callback);

  return () => {
    entry.subs.delete(callback);
    if (entry.subs.size === 0) {
      try { supabase.removeChannel(entry.channel); } catch (_) {}
      _channels.delete(key);
    }
  };
}

/**
 * One-time migration: if localStorage has data for key and Supabase has no
 * row yet, push the local value up.
 */
async function migrateFromLocalStorage(keys) {
  for (const key of keys) {
    const local = _localValue(key);
    if (!local) continue;
    try {
      const { data, error } = await supabase
        .from(TABLE)
        .select('key')
        .eq('workspace_id', WORKSPACE_ID)
        .eq('key', key)
        .single();
      if (error || !data) {
        console.log('[GPC_SUPABASE] migrating', key, 'to Supabase');
        await pushState(key, local);
      }
    } catch (e) {
      console.warn('[GPC_SUPABASE] migration failed for', key, e);
    }
  }
}

/**
 * Pull all watched keys, apply to localStorage, dispatch storage events.
 */
async function syncNow() {
  const keys = window.GPC_FIREBASE_KEYS || [];
  _setStatus('syncing');
  for (const k of keys) {
    try {
      const val = await pullState(k);
      if (val !== null) {
        try {
          window.dispatchEvent(new StorageEvent('storage', {
            key: k,
            newValue: JSON.stringify(val),
            storageArea: localStorage,
          }));
        } catch (_) {}
      }
    } catch (_) {}
  }
  _setStatus(navigator.onLine ? 'online' : 'offline');
}

// -- localStorage interceptor ------------------------------------------------
const _interceptedKeys = new Set();
const _interceptDebounce = {};
let _interceptInstalled = false;

function interceptLocalStorage(keys) {
  keys.forEach((k) => _interceptedKeys.add(k));
  if (_interceptInstalled) return;
  _interceptInstalled = true;

  Object.defineProperty(localStorage, 'setItem', {
    value: function (key, value) {
      _origSetItem(key, value);
      if (_interceptedKeys.has(key)) {
        clearTimeout(_interceptDebounce[key]);
        _interceptDebounce[key] = setTimeout(() => {
          try {
            const parsed = JSON.parse(value);
            pushState(key, parsed);
          } catch (_) {}
        }, 300);
      }
    },
    writable: true,
    configurable: true,
  });
}

// -- Export ------------------------------------------------------------------
const GPC_FIREBASE = {
  pullState,
  pushState,
  watchState,
  syncNow,
  syncStatus,
  onStatusChange(fn) { _statusListeners.push(fn); },
  migrateFromLocalStorage,
  interceptLocalStorage,
  registerSanitizer,
};
window.GPC_FIREBASE = GPC_FIREBASE;

// Well-known editor keys
const GPC_FIREBASE_KEYS = [
  'gpc_editor_v1',
  'gpc_course_overrides',
  'gpc_ui_overrides',
  'gpc_asset_overrides',
  'gpc_asset_uploads',
  'gpc_image_edits_by_src',
];
window.GPC_FIREBASE_KEYS = GPC_FIREBASE_KEYS;

let _resolveReady;
window.GPC_FIREBASE_READY = new Promise((res) => { _resolveReady = res; });

// BroadcastChannel for same-origin cross-tab sync (sub-ms, no Supabase cold-start overhead).
let _bc = null;
try { _bc = new BroadcastChannel('gpc-sync'); } catch (_) {}

if (_bc) {
  _bc.addEventListener('message', (ev) => {
    const { key, value } = ev.data || {};
    if (!key || !GPC_FIREBASE_KEYS.includes(key)) return;
    try {
      // Write to localStorage so storage event listeners (game.js) wake up.
      const serialized = JSON.stringify(value);
      localStorage.setItem(key, serialized);
      window.dispatchEvent(new StorageEvent('storage', {
        key,
        newValue: serialized,
        storageArea: localStorage,
      }));
    } catch (_) {}
  });
}

interceptLocalStorage(GPC_FIREBASE_KEYS);

const _unsubscribers = GPC_FIREBASE_KEYS.map((key) =>
  watchState(key, (value) => {
    try {
      const serialized = JSON.stringify(value);
      window.dispatchEvent(new StorageEvent('storage', {
        key,
        newValue: serialized,
        storageArea: localStorage,
      }));
      // Broadcast to other same-origin tabs (e.g. game shell + editor open side-by-side).
      if (_bc) _bc.postMessage({ key, value });
    } catch (_) {}
  })
);

window.addEventListener('beforeunload', () => {
  _unsubscribers.forEach((unsub) => { try { unsub(); } catch (_) {} });
});

migrateFromLocalStorage(GPC_FIREBASE_KEYS).finally(() => _resolveReady(GPC_FIREBASE));
