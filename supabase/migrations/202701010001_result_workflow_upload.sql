alter table public.report_cards
  add column if not exists result_file_path text,
  add column if not exists result_file_name text,
  add column if not exists result_file_type text,
  add column if not exists result_file_size bigint,
  add column if not exists result_student_snapshot jsonb;

insert into storage.buckets (id, name, public)
values ('report-results', 'report-results', false)
on conflict (id) do update set public = false;
