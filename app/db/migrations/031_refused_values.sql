-- D-107: values Oracle refused in a load of this migration are kept ('refused'), so the check before the next load flags them.
alter table dw.cfg_run_step drop constraint if exists cfg_run_step_step_check;
alter table dw.cfg_run_step add constraint cfg_run_step_step_check
  check (step ~ '^(source|mapping|prevalidate|transform|validate|hdl|oracle|round|fixes|prereq|proof|refused)(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$');
