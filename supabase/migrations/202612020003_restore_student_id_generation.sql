create table if not exists public.student_id_counters (
  id_type text not null check (id_type in ('regular', 'music')),
  id_period text not null,
  last_number integer not null default 0 check (last_number >= 0),
  primary key (id_type, id_period)
);

alter table public.student_id_counters enable row level security;
revoke all on table public.student_id_counters from public, anon, authenticated;
grant all on table public.student_id_counters to service_role;

create or replace function public.generate_student_id(p_student_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  student_row public.students%rowtype;
  admission_year text;
  start_year integer;
  counter_period text;
  next_number integer;
  generated_id text;
begin
  select *
    into student_row
    from public.students
   where id = p_student_id
   for update;

  if not found then
    raise exception 'Student not found';
  end if;

  if student_row.student_id is not null then
    return student_row.student_id;
  end if;

  select academic_year
    into admission_year
    from public.admissions
   where student_id = p_student_id
   order by created_at desc
   limit 1;

  start_year := substring(coalesce(admission_year, '') from '([0-9]{4})')::integer;
  if start_year is null then
    start_year := case
      when extract(month from current_date) >= 8 then extract(year from current_date)::integer
      else extract(year from current_date)::integer - 1
    end;
  end if;
  counter_period := format('%s/%s', start_year, start_year + 1);

  loop
    insert into public.student_id_counters (id_type, id_period, last_number)
    values ('regular', counter_period, 1)
    on conflict (id_type, id_period)
    do update set last_number = public.student_id_counters.last_number + 1
    returning last_number into next_number;

    generated_id := format(
      'COD-%s-%s',
      counter_period,
      lpad(next_number::text, 4, '0')
    );

    exit when not exists (
      select 1 from public.students where student_id = generated_id
    );
  end loop;

  update public.students
     set student_id = generated_id,
         updated_at = now()
   where id = p_student_id;

  return generated_id;
end;
$$;

revoke all on function public.generate_student_id(uuid) from public, anon, authenticated;
grant execute on function public.generate_student_id(uuid) to service_role;

notify pgrst, 'reload schema';
