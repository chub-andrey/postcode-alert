-- "Home" and "home" are the same label for one user, so /remove by label is never ambiguous.
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_user_id_label_key;
CREATE UNIQUE INDEX subscriptions_user_id_lower_label_key ON subscriptions (user_id, lower(label));
