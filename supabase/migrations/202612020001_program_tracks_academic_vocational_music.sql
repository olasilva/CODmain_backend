update public.admissions
   set track_name = case
     when lower(trim(track_name)) ~ '(music|instrument)' then 'Music'
     when lower(trim(track_name)) ~ '(vocational|mixed[[:space:]_-]*media|regular)' then 'Vocational'
     when lower(trim(track_name)) ~ '(academy|academic|mixed)' then 'Academy'
     else track_name
   end
 where track_name is not null;

update public.users
   set staff_category = case
     when lower(trim(staff_category)) ~ '(music|instrument)' then 'music'
     when lower(trim(staff_category)) ~ '(vocational|mixed[[:space:]_-]*media|regular)' then 'vocational'
     when lower(trim(staff_category)) ~ '(academy|academic|mixed)' then 'academy'
     else staff_category
   end
 where staff_category is not null;
