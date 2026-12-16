-- A direct request becomes two directions of support only when confirmed.
-- Existing group requests and active pairs keep their original meaning.
ALTER TABLE buddy_pairs ADD COLUMN connection_id TEXT;
CREATE UNIQUE INDEX buddy_pairs_connection ON buddy_pairs(connection_id,member_id)
  WHERE connection_id IS NOT NULL;

-- The issue ID and optional revoke ID are the immutable client receipts.
-- Erase a consumed, revoked or replaced code without losing those receipts.
CREATE TABLE buddy_invites (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT UNIQUE CHECK (length(code)=16 AND code NOT GLOB '*[^0-9A-F]*'),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoke_id TEXT UNIQUE,
  CHECK (revoke_id IS NULL OR code IS NULL)
);
CREATE INDEX buddy_invites_owner ON buddy_invites(owner_id);
CREATE UNIQUE INDEX buddy_invites_current ON buddy_invites(owner_id) WHERE code IS NOT NULL;
CREATE TRIGGER buddy_rotate_invite BEFORE INSERT ON buddy_invites
BEGIN
  UPDATE buddy_invites SET code=NULL WHERE owner_id=NEW.owner_id AND code IS NOT NULL;
END;

-- Lifting a restriction must never restore a previously distributed code.
CREATE TRIGGER buddy_invite_restriction_insert AFTER INSERT ON group_sharing_restrictions
WHEN NEW.active=1
BEGIN
  UPDATE buddy_invites SET code=NULL WHERE owner_id=NEW.user_id AND code IS NOT NULL;
END;
CREATE TRIGGER buddy_invite_restriction_update AFTER UPDATE OF active ON group_sharing_restrictions
WHEN NEW.active=1
BEGIN
  UPDATE buddy_invites SET code=NULL WHERE owner_id=NEW.user_id AND code IS NOT NULL;
END;

DROP TRIGGER buddy_leave_group;
CREATE TRIGGER buddy_leave_group AFTER DELETE ON group_members
BEGIN
  UPDATE buddy_pairs SET status='cancelled', updated_at=MAX(updated_at,unixepoch()*1000)
  WHERE status='pending' AND connection_id IS NULL AND OLD.user_id IN (member_id,buddy_id)
    AND NOT EXISTS (SELECT 1 FROM group_members a JOIN group_members b ON a.group_id=b.group_id
      WHERE a.user_id=buddy_pairs.member_id AND b.user_id=buddy_pairs.buddy_id);
END;

-- A legacy one-way acceptance cannot activate a mutual request, even if
-- both participants also share a group. Confirm inserts the reverse first.
CREATE TRIGGER buddy_mutual_confirm BEFORE UPDATE OF status ON buddy_pairs
WHEN NEW.connection_id IS NOT NULL AND NEW.status='active' AND NOT EXISTS (
  SELECT 1 FROM buddy_pairs other WHERE other.connection_id=NEW.connection_id
    AND other.member_id=NEW.buddy_id AND other.buddy_id=NEW.member_id AND other.status='active')
BEGIN
  SELECT RAISE(ABORT,'Mutual buddy confirmation required');
END;

-- Either person can end both directions with one action and one event.
CREATE TRIGGER buddy_mutual_end AFTER UPDATE OF status ON buddy_pairs
WHEN NEW.connection_id IS NOT NULL AND NEW.status='ended'
BEGIN
  UPDATE buddy_pairs SET status='ended',updated_at=NEW.updated_at
    WHERE connection_id=NEW.connection_id AND status='active';
END;
