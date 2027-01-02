-- Keep Voice as the playback instrument. Existing singers retain their
-- original range until they choose a vocal preset.
alter table public.user_settings add column vocal_ranges jsonb not null default '{}'::jsonb
  check (jsonb_typeof(vocal_ranges) = 'object');
comment on column public.user_settings.vocal_ranges is
  'Selected singing range and highest concert MIDI overrides by vocal range.';
