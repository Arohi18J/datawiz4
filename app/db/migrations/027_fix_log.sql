-- D-097: the change log of quick fixes made on screen in a configured migration ('fixes': what was changed, from what,
-- to what, in how many rows; values encrypted in result_enc like the other steps, counts only in the summary).
alter table dw.cfg_run_step drop constraint if exists cfg_run_step_step_check;
alter table dw.cfg_run_step add constraint cfg_run_step_step_check
  check (step ~ '^(source|mapping|prevalidate|transform|validate|hdl|oracle|round|fixes)(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$');
