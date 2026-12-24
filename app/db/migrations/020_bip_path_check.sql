-- 019's report-path check used a repeat count Postgres does not accept (over 255); same rule, within the limit.
alter table dw.tenant_settings drop constraint if exists tenant_settings_bip_report_path_check;
alter table dw.tenant_settings add constraint tenant_settings_bip_report_path_check
  check (bip_report_path is null or (length(bip_report_path) <= 300 and bip_report_path ~ '^/[A-Za-z0-9 _./-]+\.xdo$'));
