-- D-110: the walkthrough of 23 December 2026.
-- 1. A cross reference changes client data, so it takes effect only once an approver approved it. Mappings already in a
--    project are kept as they are and wait for one approval (Set up > Cross reference > Approve all).
alter table dw.cfg_xref        add column if not exists approved_by text, add column if not exists approved_at timestamptz, add column if not exists updated_by text, add column if not exists updated_at timestamptz;
alter table dw.cfg_xref_action add column if not exists approved_by text, add column if not exists approved_at timestamptz, add column if not exists updated_by text, add column if not exists updated_at timestamptz;

-- 2. Oracle values gain what a lookup or value set says about each code, so a value is checked on the row's own date.
alter table dw.cfg_oracle_value add column if not exists description text not null default '';
alter table dw.cfg_oracle_value add column if not exists enabled boolean not null default true;
alter table dw.cfg_oracle_value add column if not exists start_date date;
alter table dw.cfg_oracle_value add column if not exists end_date date;
alter table dw.cfg_oracle_value add column if not exists parent_value text not null default '';
alter table dw.cfg_oracle_value add column if not exists kind text not null default 'lookup' check (kind in ('lookup', 'value_set'));

-- 3. Flexfield segments (DFF and EFF) as Oracle defines them: read from the instance, or imported from the file Oracle
--    generates. A draft until an approver confirms it; only approved segments go into templates, HDL and checks.
create table if not exists dw.cfg_flexfield (
  tenant_id      uuid not null references dw.tenant(id),
  id             uuid not null default gen_random_uuid(),
  component      text not null check (component ~ '^[A-Za-z][A-Za-z0-9]{0,79}$'),
  kind           text not null default 'DFF' check (kind in ('DFF', 'EFF')),
  flexfield_code text not null check (flexfield_code ~ '^[A-Za-z0-9_$]{1,80}$'),
  title          text not null default '',
  context_code   text not null default 'Global Data Elements' check (length(context_code) between 1 and 120),
  attribute      text not null check (attribute ~ '^[A-Za-z_][A-Za-z0-9_]{0,119}$'),
  label          text not null default '',
  data_type      text not null default 'text' check (data_type in ('text', 'number', 'integer', 'date', 'boolean')),
  max_length     int,
  required       boolean not null default false,
  value_set      text not null default '',
  value_set_type text not null default '',
  depends_on     text not null default '',
  category_code  text not null default '',
  multi_row      boolean not null default false,
  sequence       int not null default 10,
  help           text not null default '',
  source         text not null default '',
  status         text not null default 'draft' check (status in ('draft', 'approved')),
  imported_by    text not null,
  imported_at    timestamptz not null default now(),
  approved_by    text,
  approved_at    timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, component, flexfield_code, context_code, attribute)
);

-- 4. Operations a component supports, when a person confirmed them in their own instance (View Business Objects > Supported
--    Actions). What Oracle's loader guide states is in packages/hdl/catalog/operations.json and is not repeated here.
create table if not exists dw.cfg_operation (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  component    text not null check (component ~ '^[A-Za-z][A-Za-z0-9]{0,79}$'),
  can_create   text not null default 'unknown' check (can_create in ('yes', 'no', 'unknown')),
  can_update   text not null default 'unknown' check (can_update in ('yes', 'no', 'unknown')),
  can_delete   text not null default 'unknown' check (can_delete in ('yes', 'no', 'unknown')),
  note         text not null default '' check (length(note) <= 500),
  source       text not null check (length(source) between 3 and 300),
  entered_by   text not null,
  entered_at   timestamptz not null default now(),
  approved_by  text,
  approved_at  timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, component)
);

-- 5. Differences the project accepts between a source value and the value Oracle holds. Each use is named in the report.
create table if not exists dw.cfg_equivalence (
  tenant_id    uuid not null references dw.tenant(id),
  id           uuid not null default gen_random_uuid(),
  component    text not null default '',
  field        text not null default '',
  kind         text not null check (kind in ('same_date', 'same_number', 'letter_case', 'spaces', 'value')),
  source_value text not null default '' check (length(source_value) <= 240),
  oracle_value text not null default '' check (length(oracle_value) <= 240),
  active       boolean not null default true,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  approved_by  text,
  approved_at  timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, component, field, kind, source_value, oracle_value)
);

-- 6. Field-level reconciliations: each one is kept (never overwritten), its records encrypted in parts so a large
--    migration is never held in memory at once.
create table if not exists dw.field_recon (
  tenant_id   uuid not null references dw.tenant(id),
  id          uuid not null default gen_random_uuid(),
  run_id      uuid not null,
  version     int not null,
  status      text not null default 'running' check (status in ('running', 'completed', 'failed')),
  progress    jsonb not null default '{}'::jsonb,
  summary     jsonb not null default '{}'::jsonb,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, run_id, version)
);
create table if not exists dw.field_recon_part (
  tenant_id  uuid not null references dw.tenant(id),
  recon_id   uuid not null,
  part       int not null,
  records    int not null,
  body_enc   bytea not null,
  primary key (tenant_id, recon_id, part),
  foreign key (tenant_id, recon_id) references dw.field_recon (tenant_id, id) on delete cascade
);

do $$ declare t text; begin
  foreach t in array array['cfg_flexfield', 'cfg_operation', 'cfg_equivalence', 'field_recon', 'field_recon_part'] loop
    execute format('alter table dw.%I enable row level security', t);
    execute format('alter table dw.%I force row level security', t);
    execute format('drop policy if exists tenant_isolation on dw.%I', t);
    execute format('create policy tenant_isolation on dw.%I using (tenant_id = dw.current_tenant()) with check (tenant_id = dw.current_tenant())', t);
    execute format('grant select, insert, update, delete on dw.%I to datawiz_app', t);
  end loop;
end $$;
