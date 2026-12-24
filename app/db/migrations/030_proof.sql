-- D-107: the proof from Oracle (each loaded record read back from the instance, read only) is kept as the 'proof' step.
alter table dw.cfg_run_step drop constraint if exists cfg_run_step_step_check;
alter table dw.cfg_run_step add constraint cfg_run_step_step_check
  check (step ~ '^(source|mapping|prevalidate|transform|validate|hdl|oracle|round|fixes|prereq|proof)(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$');
