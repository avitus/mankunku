-- The daily mastery snapshot can lag behind the player's synced scale level.
grant select (user_id, scale_id, level) on public.scale_proficiency to service_role;

create function public.admin_major_pentatonic(p_users uuid[])
returns table(user_id uuid, level integer, recent double precision, samples integer)
language sql stable security invoker set search_path = '' as $$
  select u.id, p.level, scores.recent, scores.samples
  from unnest(p_users) as u(id)
  left join public.scale_proficiency p on p.user_id = u.id and p.scale_id = 'major-pentatonic'
  cross join lateral (
    select avg(t.overall), count(*)::integer
    from (
      select s.overall
      from public.session_results s
      where s.user_id = u.id and s.scale_type = 'major-pentatonic'
        and (s.source is null or s.source = 'ear-training')
      order by s.timestamp desc, s.id desc
      limit 5
    ) t
  ) scores(recent, samples)
$$;

revoke all on function public.admin_major_pentatonic(uuid[]) from public, anon, authenticated;
grant execute on function public.admin_major_pentatonic(uuid[]) to service_role;
