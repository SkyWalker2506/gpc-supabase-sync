# gpc-supabase-sync

Drop-in Supabase sync layer for Golf Paper Craft editors.
Replaces gpc-firebase-sync. Public API namespace (window.GPC_FIREBASE) is identical.

## Supabase Setup

Create the kv_state table in your Supabase project:

```sql
create table if not exists kv_state (
  key text primary key,
  value jsonb,
  updated_at bigint not null default 0
);
alter table kv_state enable row level security;
create policy "anon_rw" on kv_state for all using (true) with check (true);
```

Enable Realtime for the `kv_state` table in Supabase Dashboard > Database > Replication.

## Usage

```html
<!-- Configure BEFORE loading the module -->
<script>
  window.GPC_SUPABASE_NAMESPACE = {
    url: 'https://YOUR_PROJECT.supabase.co',
    anonKey: 'YOUR_ANON_KEY'
  };
</script>
<!-- Wave 2: uncomment to switch firebase -> supabase -->
<!-- <script type="module" src="./lib/supabase-sync/src/supabase-sync.js?v=1"></script> -->
<!-- <script src="./lib/supabase-sync/src/supabase-status-pill.js?v=1" defer></script> -->
```

## API

Same as gpc-firebase-sync:

| Method | Description |
|--------|-------------|
| pullState(key) | Pull from Supabase; local wins if newer |
| pushState(key, value) | Write to both localStorage + Supabase |
| watchState(key, cb) | Real-time Postgres changes subscription |
| syncNow() | Force pull all keys, dispatch storage events |
| migrateFromLocalStorage(keys) | One-time migration on first load |
| interceptLocalStorage(keys) | Auto-mirror setItem writes (debounced 300ms) |
| registerSanitizer(key, fn) | Hook to sanitize incoming values |

## Migration from gpc-firebase-sync

1. Remove gpc-firebase-sync script tags
2. Add GPC_SUPABASE_NAMESPACE config block (see Usage above)
3. Add supabase-sync script tags
4. window.GPC_FIREBASE API is identical -- no other code changes needed

## Feature Flag

Both modules expose window.GPC_FIREBASE. Load only one at a time.
The commented script tags in each editor HTML are the Wave 2 toggle point.
