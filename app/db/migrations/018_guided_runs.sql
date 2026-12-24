-- Guided migrations (D-077): the person picks the business object and what to do with it (create new records or update
-- existing ones) before any file is read. The choice shapes mapping, validation and how the HDL lines name each record.
-- A migration can be paused ("exit and reprepare the file") and continued as a new migration on the corrected file.
alter table dw.migration_run add column if not exists object_name text;
alter table dw.migration_run add column if not exists operation text check (operation in ('create', 'update'));
alter table dw.migration_run add column if not exists guided boolean not null default false;
alter table dw.migration_run add column if not exists paused_at timestamptz;
alter table dw.migration_run add column if not exists pause_note text;
alter table dw.migration_run add column if not exists previous_run_id uuid;
alter table dw.migration_run add constraint migration_run_previous_fk foreign key (tenant_id, previous_run_id) references dw.migration_run (tenant_id, id) not valid;
