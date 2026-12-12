-- Courses are immutable geometry. Activity evidence and member participation are
-- separate, so publishing a course never publishes its author's activity.
CREATE TABLE route_record_courses (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  sport TEXT NOT NULL CHECK (sport IN ('run','ride')),
  kind TEXT NOT NULL CHECK (kind IN ('section','loop')),
  geometry TEXT NOT NULL,
  distance_m REAL NOT NULL CHECK (distance_m > 0),
  creation_receipt TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX route_record_courses_owner ON route_record_courses(owner_id,created_at);
CREATE TABLE route_record_groups (
  course_id TEXT NOT NULL REFERENCES route_record_courses(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  shared_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(course_id,group_id),
  FOREIGN KEY(group_id,shared_by) REFERENCES group_members(group_id,user_id) ON DELETE CASCADE
);
CREATE TABLE route_record_participation (
  course_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  include_history INTEGER NOT NULL CHECK(include_history IN (0,1)),
  consented_at INTEGER NOT NULL,
  PRIMARY KEY(course_id,group_id,user_id),
  FOREIGN KEY(course_id,group_id) REFERENCES route_record_groups(course_id,group_id) ON DELETE CASCADE,
  FOREIGN KEY(group_id,user_id) REFERENCES group_members(group_id,user_id) ON DELETE CASCADE
);
CREATE TABLE route_record_attempts (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES route_record_courses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  activity_id TEXT NOT NULL REFERENCES external_activities(id) ON DELETE CASCADE,
  source_activity_id TEXT NOT NULL REFERENCES external_activities(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  canonical_revision TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  evidence_hash TEXT NOT NULL,
  local_route_hash TEXT,
  matcher_version INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  date TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms > 0),
  excluded INTEGER NOT NULL DEFAULT 0 CHECK(excluded IN (0,1)),
  exclusion_version INTEGER NOT NULL DEFAULT 0 CHECK(exclusion_version >= 0),
  checked_at INTEGER NOT NULL,
  UNIQUE(course_id,user_id,activity_id,ordinal)
);
CREATE INDEX route_record_attempts_best ON route_record_attempts(course_id,user_id,elapsed_ms);
CREATE TABLE route_record_checks (
  course_id TEXT NOT NULL REFERENCES route_record_courses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  checked_at INTEGER,
  PRIMARY KEY(course_id,user_id)
);
-- A route replacement or removal withdraws its old timings immediately. These
-- derived rows can be rebuilt by a subsequent bounded history refresh.
CREATE TRIGGER route_record_route_replaced AFTER UPDATE OF route ON activity_routes
WHEN OLD.route IS NOT NEW.route
BEGIN
  DELETE FROM route_record_attempts WHERE source_activity_id=OLD.activity_id;
END;
CREATE TRIGGER route_record_route_removed AFTER DELETE ON activity_routes
BEGIN
  DELETE FROM route_record_attempts WHERE source_activity_id=OLD.activity_id;
END;
