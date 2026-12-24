-- D-082: several Oracle connections per project, parent/child components in a configured migration, reconciliation
-- of a source file against Oracle's results, and configuration versions.

-- ---------------------------------------------------------------- Oracle connections (one active per project)
-- Saved connections (TEST, DEV, PROD...). Secrets are written and read only by oracle-hcm-mcp (role datawiz_oracle),
-- encrypted with the tenant key under the same contexts as dw.oracle_connection. The app role sees only the
-- non-secret columns. Activating a connection copies it into dw.oracle_connection, which every load uses.
create table if not exists dw.oracle_connection_profile (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references dw.tenant(id),
  name             text not null check (length(name) between 2 and 80),
  environment_name text not null check (length(environment_name) between 1 and 60),
  environment      text not null check (environment in ('test','dev','production')),
  pod_url          text not null check (pod_url ~ '^https://'),
  auth_type        text not null default 'basic' check (auth_type in ('basic')),
  connection_type  text not null default 'rest_soap' check (connection_type in ('rest_soap','soap')),
  username_enc     bytea not null,
  secret_enc       bytea not null,
  status           text not null default 'not_tested' check (status in ('not_tested','verified','failed')),
  status_message   text,
  tested_at        timestamptz,
  active           boolean not null default false,
  created_by       text not null,
  created_at       timestamptz not null default now(),
  updated_by       text not null,
  updated_at       timestamptz not null default now(),
  unique (tenant_id, name)
);
create unique index if not exists oracle_connection_profile_one_active on dw.oracle_connection_profile (tenant_id) where active;
alter table dw.oracle_connection_profile enable row level security;
alter table dw.oracle_connection_profile force row level security;
drop policy if exists tenant_isolation on dw.oracle_connection_profile;
create policy tenant_isolation on dw.oracle_connection_profile using (tenant_id = dw.current_tenant()) with check (tenant_id = dw.current_tenant());
grant select (id, tenant_id, name, environment_name, environment, pod_url, auth_type, connection_type, status, status_message, tested_at, active, created_by, created_at, updated_by, updated_at)
  on dw.oracle_connection_profile to datawiz_app;
grant select, insert, update, delete on dw.oracle_connection_profile to datawiz_oracle;

alter table dw.oracle_connection add column if not exists connection_type text not null default 'rest_soap' check (connection_type in ('rest_soap','soap'));
alter table dw.oracle_connection add column if not exists profile_id uuid;
grant select (connection_type, profile_id) on dw.oracle_connection to datawiz_app;
grant update (connection_type, profile_id) on dw.oracle_connection to datawiz_oracle;
grant execute on function dw.set_oracle_connection(text,text,text,bytea,bytea) to datawiz_oracle;

-- ---------------------------------------------------------------- components of a configured migration
-- Step keys are 'source' (the run's template) or 'source:<child template id>' for a child component's own file.
alter table dw.cfg_run_step drop constraint if exists cfg_run_step_step_check;
alter table dw.cfg_run_step add constraint cfg_run_step_step_check
  check (step ~ '^(source|mapping|prevalidate|transform|validate|hdl)(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$');

-- ---------------------------------------------------------------- reconciliation of a source file against Oracle's results
create table if not exists dw.cfg_reconciliation (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references dw.tenant(id),
  template_id  uuid not null,
  name         text not null,
  source_file  text not null,
  target_file  text not null,
  keys         jsonb not null,
  summary      jsonb not null,
  result_enc   bytea not null,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, template_id) references dw.cfg_template (tenant_id, id) on delete cascade
);

-- ---------------------------------------------------------------- configuration versions
-- Every save of a template or rule keeps the previous definition; a version can be looked at and restored.
create table if not exists dw.cfg_version (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references dw.tenant(id),
  kind        text not null check (kind in ('template','validation','transform')),
  entity_id   uuid not null,
  version     int not null,
  data        jsonb not null,
  note        text,
  saved_by    text not null,
  saved_at    timestamptz not null default now(),
  unique (tenant_id, kind, entity_id, version)
);
alter table dw.cfg_template add column if not exists version int not null default 1;

do $$ declare t text; begin
  foreach t in array array['cfg_reconciliation','cfg_version'] loop
    execute format('alter table dw.%I enable row level security', t);
    execute format('alter table dw.%I force row level security', t);
    execute format('drop policy if exists tenant_isolation on dw.%I', t);
    execute format('create policy tenant_isolation on dw.%I using (tenant_id = dw.current_tenant()) with check (tenant_id = dw.current_tenant())', t);
  end loop;
end $$;
grant select, insert, delete on dw.cfg_reconciliation to datawiz_app;
grant select, insert on dw.cfg_version to datawiz_app;
