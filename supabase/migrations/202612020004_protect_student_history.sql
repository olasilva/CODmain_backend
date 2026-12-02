create or replace function public.prevent_student_history_delete()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  reference record;
  has_related_records boolean;
begin
  if tg_op = 'TRUNCATE' then
    raise exception 'Truncating student or student account records is not allowed'
      using errcode = '23503',
            constraint = 'related_records_delete_guard';
  end if;

  if tg_relid = 'public.users'::regclass
     and old.role is distinct from 'student' then
    return old;
  end if;

  for reference in
    select
      c.conrelid::regclass as child_table,
      a.attname as child_column
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = c.conkey[1]
     and not a.attisdropped
    where c.contype = 'f'
      and c.confrelid = tg_relid
      and array_length(c.conkey, 1) = 1
      and array_length(c.confkey, 1) = 1
      and not (
        tg_relid = 'public.users'::regclass
        and c.conrelid = 'public.students'::regclass
      )
    order by c.conrelid::regclass::text
  loop
    execute pg_catalog.format(
      'select exists (select 1 from %s where %I = $1)',
      reference.child_table,
      reference.child_column
    )
      into has_related_records
      using old.id;

    if has_related_records then
      raise exception 'Cannot delete %.% while related records exist in %',
        tg_table_schema, tg_table_name, reference.child_table
        using errcode = '23503',
              constraint = 'related_records_delete_guard';
    end if;
  end loop;

  return old;
end;
$$;

drop trigger if exists students_prevent_delete_with_history on public.students;
create trigger students_prevent_delete_with_history
before delete on public.students
for each row execute function public.prevent_student_history_delete();

drop trigger if exists users_prevent_student_delete_with_history on public.users;
create trigger users_prevent_student_delete_with_history
before delete on public.users
for each row execute function public.prevent_student_history_delete();

drop trigger if exists students_prevent_truncate on public.students;
create trigger students_prevent_truncate
before truncate on public.students
for each statement execute function public.prevent_student_history_delete();

drop trigger if exists users_prevent_truncate on public.users;
create trigger users_prevent_truncate
before truncate on public.users
for each statement execute function public.prevent_student_history_delete();

revoke all on function public.prevent_student_history_delete() from public, anon, authenticated;
grant execute on function public.prevent_student_history_delete() to service_role;
