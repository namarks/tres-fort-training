-- Classes on the plan P0 (docs/plans/classes-on-the-plan/plan.md): studio
-- classes (yoga, pilates, barre, spin) on one date at a time of day. The
-- iPhone matches them in its own calendar and sends only the matches; a
-- manual class (P3) shares the row.
--
-- A class is not part of the versioned plan tree: the phone resyncs its
-- calendar window often, and a plan version per sync would churn every
-- client. Like the activity log, rows are soft-deleted and ride their own
-- /api/state cursor (classes_since over updated_at).
--
-- source_key: for a calendar class, a SHA-256 digest the phone makes from
-- the calendar event's identifier and occurrence, so the raw identifier
-- never leaves the phone. A sync upserts on (user_id, source_key) and
-- removes calendar classes in its window that it no longer lists.
-- planned_class_producers: which installs (a random id the phone keeps per
-- account) currently list a calendar class. A sync withdraws only its own
-- install, and a class leaves the plan once no install lists it, so two
-- phones never undo each other, even when both chose the same booking.
-- dismissed: the member removed the class, so later syncs keep it removed.
-- attendance: the member's own "went" or "missed" (P1 also sets it from a
-- recorded workout). A class with attendance is never removed by a sync.
CREATE TABLE planned_classes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('calendar', 'manual')),
  source_key TEXT CHECK (source_key IS NULL OR length(source_key) = 64),
  date TEXT NOT NULL,
  start_time TEXT NOT NULL CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  duration_min INTEGER NOT NULL CHECK (duration_min BETWEEN 5 AND 600),
  sport TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  studio TEXT CHECK (studio IS NULL OR length(studio) BETWEEN 1 AND 120),
  attendance TEXT CHECK (attendance IS NULL OR attendance IN ('went', 'missed')),
  dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((source = 'calendar') = (source_key IS NOT NULL)),
  UNIQUE (user_id, source_key)
);
CREATE INDEX ix_planned_classes_sync ON planned_classes(user_id, updated_at);
CREATE INDEX ix_planned_classes_date ON planned_classes(user_id, date);

CREATE TABLE planned_class_producers (
  class_id TEXT NOT NULL REFERENCES planned_classes(id) ON DELETE CASCADE,
  origin TEXT NOT NULL CHECK (length(origin) = 36),
  PRIMARY KEY (class_id, origin)
) WITHOUT ROWID;

-- A request authenticated before account deletion must not recreate rows
-- after it (the owner's retained tombstone row keeps the users FK valid).
CREATE TRIGGER reject_deleted_planned_class
BEFORE INSERT ON planned_classes
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id)
  OR EXISTS (SELECT 1 FROM account_deletion_receipts WHERE user_id = NEW.user_id)
BEGIN
  SELECT RAISE(ABORT, 'deleted_user');
END;
