-- BIP reconciliation reports (D-080): SQL that DataWiz writes (or a person writes) runs on the Oracle pod through one
-- BI Publisher "query runner" report, read only. Saved queries are kept per project; each run's result is kept encrypted
-- (it holds Oracle data) so the report can be downloaded and shared later.
alter table dw.tenant_settings add column if not exists bip_report_path text
  check (bip_report_path is null or bip_report_path ~ '^/[A-Za-z0-9 _./-]{1,300}\.xdo$');
alter table dw.tenant_settings add column if not exists bip_show_personal boolean not null default false;
grant update (bip_report_path, bip_show_personal) on dw.tenant_settings to datawiz_app;

create table if not exists dw.bip_query (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  name         text not null check (length(name) between 1 and 120),
  object_name  text,
  sql_text     text not null check (length(sql_text) between 1 and 20000),
  created_by   text not null,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, name)
);
alter table dw.bip_query enable row level security;
alter table dw.bip_query force row level security;
drop policy if exists tenant_isolation on dw.bip_query;
create policy tenant_isolation on dw.bip_query using (tenant_id = dw.current_tenant()) with check (tenant_id = dw.current_tenant());
grant select, insert, delete on dw.bip_query to datawiz_app;

create table if not exists dw.bip_result (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  run_id       uuid not null,
  query_name   text not null,
  generated    boolean not null,
  sql_sha256   text not null,
  sql_text     text not null,
  row_count    integer not null,
  truncated    boolean not null default false,
  result_enc   bytea not null,
  ran_by       text not null,
  ran_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, run_id) references dw.migration_run (tenant_id, id)
);
create index if not exists bip_result_run on dw.bip_result (tenant_id, run_id, ran_at desc);
alter table dw.bip_result enable row level security;
alter table dw.bip_result force row level security;
drop policy if exists tenant_isolation on dw.bip_result;
create policy tenant_isolation on dw.bip_result using (tenant_id = dw.current_tenant()) with check (tenant_id = dw.current_tenant());
grant select, insert on dw.bip_result to datawiz_app;
