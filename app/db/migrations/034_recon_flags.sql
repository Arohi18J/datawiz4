-- Walkthrough follow-up (D-112): Oracle's REST answers flags as true/false where HDL takes Y/N; that is an equivalence a
-- project can see and switch off like the others. Only a table of 033 is touched.
alter table dw.cfg_equivalence drop constraint if exists cfg_equivalence_kind_check;
alter table dw.cfg_equivalence add constraint cfg_equivalence_kind_check check (kind in ('same_date', 'same_number', 'yes_no', 'letter_case', 'spaces', 'value'));
