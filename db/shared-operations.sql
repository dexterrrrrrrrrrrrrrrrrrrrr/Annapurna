-- One bounded snapshot per provisioned private workspace. No anonymous creation/deletion.
create table if not exists public.annapurna_operations (
  workspace_id text primary key check (workspace_id ~ '^[0-9a-f]{64}$'),
  revision bigint not null default 0 check (revision >= 0),
  snapshot jsonb check (snapshot is null or (jsonb_typeof(snapshot) = 'object' and octet_length(snapshot::text) <= 1500000))
);
alter table public.annapurna_operations enable row level security;
revoke all on public.annapurna_operations from public, anon, authenticated;
grant select, update (revision, snapshot) on public.annapurna_operations to anon;
create policy annapurna_workspace_read on public.annapurna_operations for select to anon
  using (workspace_id = encode(sha256(convert_to(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-annapurna-workspace', ''), 'UTF8')), 'hex'));
create policy annapurna_workspace_write on public.annapurna_operations for update to anon
  using (workspace_id = encode(sha256(convert_to(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-annapurna-workspace', ''), 'UTF8')), 'hex'))
  with check (workspace_id = encode(sha256(convert_to(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-annapurna-workspace', ''), 'UTF8')), 'hex'));
