-- Workspace/archive split: archived posts are retained (row + R2 thumbnail)
-- but excluded from the public feed and the /admin workspace. Syncs preserve
-- is_archived (the social_posts upsert omits it); only an explicit permanent
-- delete in /admin removes a row.
ALTER TABLE social_posts ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;
