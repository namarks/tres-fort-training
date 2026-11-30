-- Widen the client CHECKs while preserving the first/last uses and UTC days
-- already recorded under migration 0078. These tables have no inbound FKs.
CREATE TABLE member_app_use_v80 (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client TEXT NOT NULL CHECK (client IN ('ios', 'android', 'web', 'coach')),
  build TEXT NOT NULL DEFAULT '',
  os_version TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, client, build)
);
INSERT INTO member_app_use_v80 (user_id, client, build, os_version, first_seen_at, last_seen_at)
SELECT user_id, client, build, os_version, first_seen_at, last_seen_at FROM member_app_use;
DROP TABLE member_app_use;
ALTER TABLE member_app_use_v80 RENAME TO member_app_use;

CREATE TABLE member_active_days_v80 (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  client TEXT NOT NULL CHECK (client IN ('ios', 'android', 'web', 'coach')),
  PRIMARY KEY (user_id, day, client)
);
INSERT INTO member_active_days_v80 (user_id, day, client)
SELECT user_id, day, client FROM member_active_days;
DROP TABLE member_active_days;
ALTER TABLE member_active_days_v80 RENAME TO member_active_days;
CREATE INDEX idx_member_active_days_day ON member_active_days (day);
