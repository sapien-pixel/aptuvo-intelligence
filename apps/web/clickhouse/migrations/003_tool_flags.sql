ALTER TABLE events ADD COLUMN IF NOT EXISTS unknown_tool Bool DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS suspect_fabricated_id Bool DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS fabricated_arg Nullable(String);
