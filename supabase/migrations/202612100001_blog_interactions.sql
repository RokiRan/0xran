-- Anonymous likes, comments, replies, and IP-hash rate limiting for the blog.
-- Public/anon roles intentionally receive no table policies: all access goes
-- through the serverless API with the Supabase secret key.

create table public.blog_post_likes (
  post_slug text not null check (post_slug ~ '^[a-z0-9][a-z0-9-]{0,149}$'),
  visitor_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (post_slug, visitor_id)
);

create table public.blog_comments (
  id uuid primary key default gen_random_uuid(),
  post_slug text not null check (post_slug ~ '^[a-z0-9][a-z0-9-]{0,149}$'),
  parent_id uuid references public.blog_comments(id) on delete cascade,
  nickname text not null check (char_length(nickname) between 1 and 30),
  content text not null check (char_length(content) between 1 and 1000),
  status text not null default 'published' check (status in ('published', 'hidden')),
  created_at timestamptz not null default now()
);

create index blog_comments_post_created_idx
  on public.blog_comments (post_slug, status, created_at);
create index blog_comments_parent_idx
  on public.blog_comments (parent_id);

create table public.blog_rate_limits (
  key text primary key,
  window_start timestamptz not null,
  count integer not null
);

alter table public.blog_post_likes enable row level security;
alter table public.blog_comments enable row level security;
alter table public.blog_rate_limits enable row level security;

comment on table public.blog_post_likes is 'One anonymous browser visitor ID per post; service-role API access only.';
comment on table public.blog_comments is 'Anonymous blog comments. Hide spam by setting status to hidden.';
comment on table public.blog_rate_limits is 'Salted IP/action hashes, never raw IP addresses.';

-- Atomically increment a fixed-window rate limit. Returns true when allowed.
create or replace function public.blog_hit_rate_limit(
  p_key text,
  p_window_seconds integer,
  p_limit integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_count integer;
begin
  insert into public.blog_rate_limits (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update set
    window_start = case
      when public.blog_rate_limits.window_start <= now() - make_interval(secs => p_window_seconds)
        then now()
      else public.blog_rate_limits.window_start
    end,
    count = case
      when public.blog_rate_limits.window_start <= now() - make_interval(secs => p_window_seconds)
        then 1
      else public.blog_rate_limits.count + 1
    end
  returning count into current_count;

  -- A small probabilistic cleanup keeps this table bounded without a cron job.
  if random() < 0.01 then
    delete from public.blog_rate_limits where window_start < now() - interval '7 days';
  end if;

  return current_count <= p_limit;
end;
$$;

-- Serialize each visitor's toggle per post so double clicks cannot create
-- inconsistent state, then return the new state and exact like count.
create or replace function public.blog_toggle_like(
  p_post_slug text,
  p_visitor_id uuid
)
returns table (liked boolean, likes bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_liked boolean;
begin
  perform pg_advisory_xact_lock(
    hashtextextended(p_post_slug || ':' || p_visitor_id::text, 0)
  );

  if exists (
    select 1 from public.blog_post_likes
    where post_slug = p_post_slug and visitor_id = p_visitor_id
  ) then
    delete from public.blog_post_likes
    where post_slug = p_post_slug and visitor_id = p_visitor_id;
    next_liked := false;
  else
    insert into public.blog_post_likes (post_slug, visitor_id)
    values (p_post_slug, p_visitor_id);
    next_liked := true;
  end if;

  return query
    select next_liked, count(*)
    from public.blog_post_likes
    where post_slug = p_post_slug;
end;
$$;

-- New projects do not necessarily grant Data API table privileges by default.
-- Keep these deliberately narrow: comments can be read/inserted, likes read,
-- and all privileged mutations remain inside the controlled SQL functions.
grant select on public.blog_post_likes to service_role;
grant select, insert on public.blog_comments to service_role;

revoke all on function public.blog_hit_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.blog_toggle_like(text, uuid) from public, anon, authenticated;
grant execute on function public.blog_hit_rate_limit(text, integer, integer) to service_role;
grant execute on function public.blog_toggle_like(text, uuid) to service_role;
