-- Image Board: one saved spatial layout per owned image.
-- Requires migration 009, which defines public.is_file_owner(uuid).

create table if not exists public.image_board_layouts (
  file_id uuid primary key references public.files(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  x double precision not null,
  y double precision not null,
  width double precision not null,
  height double precision not null,
  updated_at timestamptz not null default now(),
  check (width > 0),
  check (height > 0)
);

create index if not exists idx_image_board_layouts_user_id
  on public.image_board_layouts(user_id);

alter table public.image_board_layouts enable row level security;

create policy "Users can view their own image layouts"
  on public.image_board_layouts
  for select
  using (user_id = auth.uid());

create policy "Users can insert their own image layouts"
  on public.image_board_layouts
  for insert
  with check (
    user_id = auth.uid()
    and public.is_file_owner(file_id)
  );

create policy "Users can update their own image layouts"
  on public.image_board_layouts
  for update
  using (
    user_id = auth.uid()
    and public.is_file_owner(file_id)
  )
  with check (
    user_id = auth.uid()
    and public.is_file_owner(file_id)
  );

create policy "Users can delete their own image layouts"
  on public.image_board_layouts
  for delete
  using (user_id = auth.uid());
