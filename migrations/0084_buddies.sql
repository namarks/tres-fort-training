-- Directional support is separate from the versioned workout plan. A new
-- request always has a new id, even between two former buddies.
CREATE TABLE buddy_pairs (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  buddy_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','active','declined','cancelled','ended')),
  missed INTEGER NOT NULL DEFAULT 1 CHECK (missed IN (0,1)),
  upcoming INTEGER NOT NULL DEFAULT 1 CHECK (upcoming IN (0,1)),
  finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0,1)),
  finished_since INTEGER,
  names INTEGER NOT NULL DEFAULT 1 CHECK (names IN (0,1)),
  hour INTEGER NOT NULL DEFAULT 8 CHECK (hour BETWEEN 0 AND 23),
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK (member_id <> buddy_id),
  CHECK (finished = (finished_since IS NOT NULL)),
  CHECK (status <> 'active' OR accepted_at IS NOT NULL)
);
CREATE UNIQUE INDEX buddy_pairs_live ON buddy_pairs(member_id,buddy_id)
  WHERE status IN ('pending','active');
CREATE INDEX buddy_pairs_member ON buddy_pairs(member_id,buddy_id,created_at);
CREATE INDEX buddy_pairs_buddy ON buddy_pairs(buddy_id,status);
CREATE INDEX buddy_pairs_status ON buddy_pairs(status,id);

-- Every intent, including a settings change, has an immutable receipt.
-- An old retry must never restore preferences the member has since withdrawn.
CREATE TABLE buddy_actions (
  id TEXT PRIMARY KEY,
  pair_id TEXT NOT NULL REFERENCES buddy_pairs(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  intent_sha256 TEXT NOT NULL
);
CREATE INDEX buddy_actions_pair ON buddy_actions(pair_id);
CREATE INDEX buddy_actions_actor ON buddy_actions(actor_id);

CREATE TABLE buddy_nudges (
  id TEXT PRIMARY KEY,
  pair_id TEXT NOT NULL REFERENCES buddy_pairs(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('ask','nudge','reply')),
  day TEXT NOT NULL,
  message TEXT,
  reply_to TEXT UNIQUE REFERENCES buddy_nudges(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  CHECK ((kind = 'reply') = (reply_to IS NOT NULL)),
  CHECK ((kind = 'ask') = (message IS NULL)),
  CHECK (kind <> 'nudge' OR message IN ('You got this','Go do it today','Want company?')),
  CHECK (kind <> 'reply' OR message IN ('On it','Not today'))
);
CREATE INDEX buddy_nudges_day ON buddy_nudges(pair_id,day,kind);
CREATE INDEX buddy_nudges_sender ON buddy_nudges(sender_id);

-- The in-app feed doubles as an outbox. Manual events use the intent UUID,
-- automatic ones have a deterministic id. No workout or recipient names.
CREATE TABLE buddy_events (
  id TEXT PRIMARY KEY,
  pair_id TEXT NOT NULL REFERENCES buddy_pairs(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('request','accepted','declined','ended','ask','nudge','reply',
    'missed','skipped','upcoming','missed_upcoming','finished')),
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  push_enabled INTEGER NOT NULL DEFAULT 0 CHECK (push_enabled IN (0,1)),
  -- True only when the nudge preceded the completion, regardless of when
  -- the cron first observed that completion.
  encouraged INTEGER NOT NULL DEFAULT 0 CHECK (encouraged IN (0,1) AND (encouraged=0 OR kind='finished')),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0,1))
);
CREATE INDEX buddy_events_recipient ON buddy_events(recipient_id,created_at DESC);
CREATE INDEX buddy_events_pair ON buddy_events(pair_id,day,kind);
CREATE INDEX buddy_events_outbox ON buddy_events(created_at,id) WHERE push_enabled=1 AND delivered_at IS NULL AND withdrawn=0;

-- The existing block API upserts. Either path must end both directions in
-- the same write, even when someone immediately unblocks the other person.
CREATE TRIGGER buddy_block_insert AFTER INSERT ON group_member_blocks
WHEN NEW.active = 1
BEGIN
  UPDATE buddy_pairs SET status='ended', updated_at=MAX(updated_at,NEW.created_at)
  WHERE status IN ('pending','active') AND
    ((member_id=NEW.blocker_id AND buddy_id=NEW.blocked_id)
      OR (member_id=NEW.blocked_id AND buddy_id=NEW.blocker_id));
END;
CREATE TRIGGER buddy_block_update AFTER UPDATE OF active ON group_member_blocks
WHEN NEW.active = 1
BEGIN
  UPDATE buddy_pairs SET status='ended', updated_at=MAX(updated_at,unixepoch()*1000)
  WHERE status IN ('pending','active') AND
    ((member_id=NEW.blocker_id AND buddy_id=NEW.blocked_id)
      OR (member_id=NEW.blocked_id AND buddy_id=NEW.blocker_id));
END;

-- Losing the last shared group withdraws open invitations. Already accepted
-- relationships continue without membership in the same group.
CREATE TRIGGER buddy_leave_group AFTER DELETE ON group_members
BEGIN
  UPDATE buddy_pairs SET status='cancelled', updated_at=MAX(updated_at,unixepoch()*1000)
  WHERE status='pending' AND OLD.user_id IN (member_id,buddy_id)
    AND NOT EXISTS (SELECT 1 FROM group_members a JOIN group_members b ON a.group_id=b.group_id
      WHERE a.user_id=buddy_pairs.member_id AND b.user_id=buddy_pairs.buddy_id);
END;

-- Keep dedupe keys even when consent is withdrawn. Re-enabling alerts
-- later cannot deliver anything that was withdrawn.
CREATE TRIGGER buddy_settings_withdrawn AFTER UPDATE OF missed,upcoming,finished ON buddy_pairs
BEGIN
  UPDATE buddy_events SET withdrawn=1 WHERE pair_id=NEW.id AND (
    (NEW.missed=0 AND kind IN ('missed','skipped','missed_upcoming')) OR
    (NEW.upcoming=0 AND kind IN ('upcoming','missed_upcoming')) OR
    (NEW.finished=0 AND kind='finished' AND encouraged=0));
END;

-- A reply about yesterday can arrive after the morning check. Correct the
-- feed and send only the reply, never a queued miss. The matching cron
-- guard covers a reply committed while the calendar was being read.
CREATE TRIGGER buddy_late_skip AFTER INSERT ON buddy_nudges
WHEN NEW.kind='reply' AND NEW.message='Not today'
BEGIN
  UPDATE buddy_events SET push_enabled=0,
    withdrawn=CASE WHEN kind='upcoming' THEN 1 ELSE withdrawn END, kind='skipped'
    WHERE pair_id=NEW.pair_id AND day=date(NEW.day,'+1 day')
      AND kind IN ('missed','missed_upcoming','upcoming');
END;
-- Neither participant can manage an invisible relationship. Don't resume
-- sharing or revive pending invitations when a restriction is lifted.
CREATE TRIGGER buddy_restriction_insert AFTER INSERT ON group_sharing_restrictions
WHEN NEW.active=1
BEGIN
  UPDATE buddy_pairs SET status=CASE status WHEN 'pending' THEN 'cancelled' ELSE 'ended' END,
    updated_at=MAX(updated_at,NEW.updated_at)
    WHERE status IN ('pending','active') AND NEW.user_id IN (member_id,buddy_id);
  UPDATE buddy_events SET withdrawn=1
    WHERE pair_id IN (SELECT id FROM buddy_pairs WHERE member_id=NEW.user_id OR buddy_id=NEW.user_id);
END;
CREATE TRIGGER buddy_restriction_update AFTER UPDATE OF active ON group_sharing_restrictions
WHEN NEW.active=1
BEGIN
  UPDATE buddy_pairs SET status=CASE status WHEN 'pending' THEN 'cancelled' ELSE 'ended' END,
    updated_at=MAX(updated_at,NEW.updated_at)
    WHERE status IN ('pending','active') AND NEW.user_id IN (member_id,buddy_id);
  UPDATE buddy_events SET withdrawn=1
    WHERE pair_id IN (SELECT id FROM buddy_pairs WHERE member_id=NEW.user_id OR buddy_id=NEW.user_id);
END;
