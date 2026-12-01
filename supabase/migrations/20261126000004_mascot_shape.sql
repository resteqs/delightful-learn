-- Add mascot_shape to public.profiles so teammates see each other's custom Kubo shape.
alter table public.profiles
  add column if not exists mascot_shape text not null default 'cube';
