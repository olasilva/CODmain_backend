update public.admissions
   set track_name = 'Academy'
 where lower(trim(track_name)) in ('academic', 'academy');

update public.users
   set staff_category = 'academy'
 where lower(trim(staff_category)) in ('academic', 'academy');
