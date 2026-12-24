-- D-102: every version of a migration's reports is kept and can be downloaded again (HDL zips and .dat files keep their
-- older versions in dw.hdl_file, with the files moved to work/<run>/hdl/versions/<when>/ instead of being deleted).
-- A report version is saved whenever a report is made and its content differs from the last saved one of that kind.
create table if not exists dw.run_report (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references dw.tenant(id),
  run_id        uuid not null,
  kind          text not null check (kind ~ '^[a-z][a-z0-9_.:-]{0,60}$'),
  label         text not null,
  file_name     text not null,
  content_hash  text not null,
  sha256        text not null,
  bytes         bigint not null,
  storage_path  text not null,
  made_by       text not null,
  created_at    timestamptz not null default now(),
  foreign key (tenant_id, run_id) references dw.migration_run (tenant_id, id) on delete cascade
);
create index if not exists run_report_run on dw.run_report (run_id, kind, created_at desc);
alter table dw.run_report enable row level security;
alter table dw.run_report force row level security;
drop policy if exists tenant_isolation on dw.run_report;
create policy tenant_isolation on dw.run_report using (tenant_id = dw.current_tenant()) with check (tenant_id = dw.current_tenant());
grant select, insert on dw.run_report to datawiz_app;
