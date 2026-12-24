-- D-082: the HDL operation a template's lines use (MERGE adds or changes; DELETE removes), set per template.
alter table dw.cfg_template add column if not exists operation text not null default 'MERGE' check (operation in ('MERGE','DELETE'));
