alter table public.payments
  add column if not exists academic_session text,
  add column if not exists receipt_number text;

alter table public.invoices
  add column if not exists academic_session text,
  add column if not exists receipt_number text;

create index if not exists payments_student_session_status_idx
  on public.payments (student_id, academic_session, status);
