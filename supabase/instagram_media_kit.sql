-- Tokens are available only to the Edge Function's service role.
create table if not exists public.instagram_media_kit_connections (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  access_token text not null
);
alter table public.instagram_media_kit_connections enable row level security;
revoke all on public.instagram_media_kit_connections from public, anon, authenticated;
grant select, insert, update on public.instagram_media_kit_connections to service_role;

-- Only the Edge Function can write the result of an Instagram authorization.
create or replace function public.save_instagram_media_kit(
  p_user uuid, p_username text, p_followers bigint, p_token text
) returns boolean language sql set search_path = '' as $$
  with updated as (
    update public.profiles
    set socials = socials || jsonb_build_object('instagram', p_username),
        social_stats = social_stats || jsonb_build_object(
          'instagramFollowers', p_followers::text,
          'instagramSync', jsonb_build_object(
            'username', p_username, 'followers', p_followers::text,
            'updatedAt', floor(extract(epoch from now()) * 1000)::bigint
          ),
          'updatedAt', floor(extract(epoch from now()) * 1000)::bigint
        )
    where id = p_user and role = 'INFLUENCER' and status <> 'BANNED'
    returning id
  ), connection as (
    insert into public.instagram_media_kit_connections (user_id, access_token)
    select id, p_token from updated where p_token is not null
    on conflict (user_id) do update set access_token = excluded.access_token
  )
  select exists(select 1 from updated);
$$;
revoke all on function public.save_instagram_media_kit(uuid, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.save_instagram_media_kit(uuid, text, bigint, text)
  to service_role;

-- Only a trusted server refresh can mint a synced-count label. Members may
-- edit their count/handle, which makes it self-reported, but cannot forge or
-- replace the last trusted snapshot. Normal profile saves preserve it.
create or replace function public.protect_social_provenance()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if tg_op = 'INSERT' then
      if new.social_stats->'instagramSync' is not null then
        raise exception 'Instagram sync details are managed by Ping';
      end if;
    elsif not (new.social_stats ? 'instagramSync') and old.social_stats ? 'instagramSync' then
      -- Older clients can save without dropping the trusted snapshot.
      new.social_stats := new.social_stats || jsonb_build_object('instagramSync', old.social_stats->'instagramSync');
    elsif new.social_stats->'instagramSync' is distinct from old.social_stats->'instagramSync' then
      raise exception 'Instagram sync details are managed by Ping';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_social_provenance on public.profiles;
create trigger profiles_social_provenance before insert or update on public.profiles
  for each row execute function public.protect_social_provenance();
