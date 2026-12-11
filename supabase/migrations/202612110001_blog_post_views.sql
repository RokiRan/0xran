-- Per-post page views. Chinese and English routes share the same post slug.
-- Public/anon roles receive no table access; increments go through the API.

create table public.blog_post_views (
  post_slug text primary key check (post_slug ~ '^[a-z0-9][a-z0-9-]{0,149}$'),
  views bigint not null default 0 check (views >= 0),
  updated_at timestamptz not null default now()
);

alter table public.blog_post_views enable row level security;

comment on table public.blog_post_views is 'Atomic page-view counters shared by both language versions of a post.';

create or replace function public.blog_increment_post_view(
  p_post_slug text
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_views bigint;
begin
  if p_post_slug !~ '^[a-z0-9][a-z0-9-]{0,149}$' then
    raise exception 'Invalid post slug';
  end if;

  insert into public.blog_post_views (post_slug, views)
  values (p_post_slug, 1)
  on conflict (post_slug) do update set
    views = public.blog_post_views.views + 1,
    updated_at = now()
  returning views into next_views;

  return next_views;
end;
$$;

comment on function public.blog_increment_post_view(text) is 'Atomically increment and return a post page-view counter.';

revoke all on function public.blog_increment_post_view(text) from public, anon, authenticated;
grant execute on function public.blog_increment_post_view(text) to service_role;
