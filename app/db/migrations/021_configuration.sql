-- Configuration-driven migration (D-081). A project configures templates (business object components and their fields),
-- cross references, Oracle configuration values (imported from Oracle reports), header mappings, validation rules and
-- transformation rules; a configured migration processes a file only by its selected template and approved configuration.
-- Every table: tenant_id + forced RLS. Source data stays in the tenant's files; derived results are stored encrypted.

create table if not exists dw.cfg_template (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  name         text not null check (length(name) between 1 and 120),
  object_name  text not null check (object_name ~ '^[A-Za-z][A-Za-z0-9]{0,79}$'),
  dat_file     text not null check (dat_file ~ '^[A-Za-z0-9_-]{1,80}\.dat$'),
  category     text not null default '' check (length(category) <= 80),
  sequence     integer not null default 10 check (sequence between 0 and 100000),
  parent_id    uuid,
  description  text not null default '' check (length(description) <= 2000),
  fields       jsonb not null default '[]',
  created_by   text not null,
  created_at   timestamptz not null default now(),
  updated_by   text,
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, name),
  foreign key (tenant_id, parent_id) references dw.cfg_template (tenant_id, id)
);

create table if not exists dw.cfg_xref_action (
  tenant_id      uuid not null references dw.tenant(id),
  id             uuid not null default gen_random_uuid(),
  xlookup        text not null check (length(xlookup) between 1 and 80),
  oracle_action  text not null check (length(oracle_action) between 1 and 80),
  legacy_action  text not null check (length(legacy_action) between 1 and 240),
  oracle_reason  text not null default '' check (length(oracle_reason) <= 80),
  legacy_reason  text not null default '' check (length(legacy_reason) <= 240),
  created_by     text not null,
  created_at     timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, xlookup, legacy_action, legacy_reason)
);

create table if not exists dw.cfg_xref (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  xlookup      text not null check (length(xlookup) between 1 and 80),
  oracle_code  text not null check (length(oracle_code) between 1 and 240),
  oracle_name  text not null default '' check (length(oracle_name) <= 240),
  legacy_code  text not null check (length(legacy_code) between 1 and 240),
  legacy_name  text not null default '' check (length(legacy_name) <= 240),
  country      text not null default '' check (country ~ '^([A-Z]{2})?$'),
  created_by   text not null,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, xlookup, legacy_code, country)
);

create table if not exists dw.cfg_oracle_value (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  name         text not null check (length(name) between 1 and 120),
  oracle_code  text not null check (length(oracle_code) between 1 and 240),
  oracle_name  text not null default '' check (length(oracle_name) <= 240),
  country      text not null default '' check (country ~ '^([A-Z]{2})?$'),
  status       text not null default 'draft' check (status in ('draft', 'approved')),
  source_file  text not null default '',
  imported_by  text not null,
  imported_at  timestamptz not null default now(),
  approved_by  text,
  approved_at  timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, name, oracle_code, country)
);

create table if not exists dw.cfg_header_map (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  template_id  uuid not null,
  name         text not null check (length(name) between 1 and 120),
  mappings     jsonb not null,
  headers      jsonb not null default '[]',
  approved_by  text,
  approved_at  timestamptz,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, template_id, name),
  foreign key (tenant_id, template_id) references dw.cfg_template (tenant_id, id) on delete cascade
);

create table if not exists dw.cfg_validation_rule (
  tenant_id      uuid not null references dw.tenant(id),
  id             uuid not null default gen_random_uuid(),
  template_id    uuid,
  name           text not null check (length(name) between 1 and 120),
  field          text not null default '',
  check_type     text not null check (check_type in ('mandatory','data_type','max_length','pattern','duplicate','date_compare','date_continuity',
                   'cross_record','conditional','lookup','xref','allowed_values')),
  expression     text not null default '' check (length(expression) <= 1000),
  column1        text not null default '',
  condition      text not null default '',
  column2        text not null default '',
  value          text not null default '' check (length(value) <= 1000),
  error_message  text not null check (length(error_message) between 1 and 500),
  severity       text not null default 'error' check (severity in ('error', 'warning')),
  country        text not null default '' check (country ~ '^([A-Z]{2})?$'),
  country_field  text not null default '',
  active         boolean not null default true,
  created_by     text not null,
  created_at     timestamptz not null default now(),
  updated_by     text,
  updated_at     timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, template_id, name),
  foreign key (tenant_id, template_id) references dw.cfg_template (tenant_id, id) on delete cascade
);

-- Transformation rules change derived output only. A rule takes effect only once an approver activates it (approved_by).
create table if not exists dw.cfg_transform_rule (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  template_id  uuid,
  name         text not null check (length(name) between 1 and 120),
  field        text not null check (length(field) between 1 and 120),
  operation    text not null check (operation in ('static','default','copy','xref','conditional','date_format','trim','upper','lower',
                 'remove_leading_zeros','replace','substring','pad_left','formula')),
  column1      text not null default '',
  condition    text not null default '',
  column2      text not null default '',
  value        text not null default '' check (length(value) <= 1000),
  value_kind   text not null default 'text' check (value_kind in ('text', 'field', 'formula')),
  sequence     integer not null default 10,
  active       boolean not null default false,
  approved_by  text,
  approved_at  timestamptz,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  updated_by   text,
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, template_id, name),
  foreign key (tenant_id, template_id) references dw.cfg_template (tenant_id, id) on delete cascade,
  check (not active or approved_by is not null)
);

-- A configured migration is a migration run (so the Oracle submit gate, load, results, reconciliation and BIP work as
-- for any run) that names its template and header mapping. Its step results are kept here, encrypted.
alter table dw.migration_run add column if not exists mode text not null default 'pipeline' check (mode in ('pipeline', 'configured'));
alter table dw.migration_run add column if not exists cfg_template_id uuid;
alter table dw.migration_run add column if not exists cfg_header_map_id uuid;

create table if not exists dw.cfg_run_step (
  tenant_id   uuid not null references dw.tenant(id),
  run_id      uuid not null,
  step        text not null check (step in ('source','mapping','prevalidate','transform','validate','hdl')),
  summary     jsonb not null default '{}',
  result_enc  bytea,
  done_by     text not null,
  done_at     timestamptz not null default now(),
  primary key (tenant_id, run_id, step),
  foreign key (tenant_id, run_id) references dw.migration_run (tenant_id, id) on delete cascade
);

do $$ declare t text; begin
  foreach t in array array['cfg_template','cfg_xref_action','cfg_xref','cfg_oracle_value','cfg_header_map','cfg_validation_rule','cfg_transform_rule','cfg_run_step'] loop
    execute format('alter table dw.%I enable row level security', t);
    execute format('alter table dw.%I force row level security', t);
    execute format('drop policy if exists tenant_isolation on dw.%I', t);
    execute format('create policy tenant_isolation on dw.%I using (tenant_id = dw.current_tenant()) with check (tenant_id = dw.current_tenant())', t);
    execute format('grant select, insert, update, delete on dw.%I to datawiz_app', t);
  end loop;
end $$;
grant update (mode, cfg_template_id, cfg_header_map_id) on dw.migration_run to datawiz_app;
