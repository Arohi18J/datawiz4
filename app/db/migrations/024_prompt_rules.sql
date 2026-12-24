-- D-092: the sentence a rule was written from (AI prompt rules). What runs is the programmed rule beside it, never the sentence.
alter table dw.cfg_validation_rule add column if not exists prompt text not null default '' check (length(prompt) <= 1000);
alter table dw.cfg_transform_rule add column if not exists prompt text not null default '' check (length(prompt) <= 1000);
