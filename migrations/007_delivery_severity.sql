-- The level the person was told about, so the next message can say "raised" or "lowered".
ALTER TABLE deliveries ADD COLUMN severity text;
