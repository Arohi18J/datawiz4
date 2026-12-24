-- D-096: Check against Oracle and fix rounds of a configured migration. Two more run steps: 'oracle' (the latest read-only
-- check of the run's values against the instance: what is missing and what Oracle has instead, encrypted like the others)
-- and 'round' (which records Oracle refused at the last load, so a fix round sends only those again in the same migration).
alter table dw.cfg_run_step drop constraint if exists cfg_run_step_step_check;
alter table dw.cfg_run_step add constraint cfg_run_step_step_check
  check (step ~ '^(source|mapping|prevalidate|transform|validate|hdl|oracle|round)(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$');
