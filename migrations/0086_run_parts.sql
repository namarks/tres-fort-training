-- Migration 0086: the running and walking parts of a run
-- (docs/plans/run-detail-charts P9).
--
-- run_parts is JSON text in the shape of src/runParts.ts, found from the
-- run's own distance over moving time, so a walked warm-up, break or last
-- mile doesn't bury the pace of what was run. The parts add up to the row's
-- moving_time_sec and distance_m, which are never changed: the whole workout
-- stays stored and shown. Null when the run had no walking or its track
-- can't say. run_parts_key names the track, the totals and the rules version
-- the parts came from, so they are found again only when one changes.
ALTER TABLE external_activities ADD COLUMN run_parts TEXT;
ALTER TABLE external_activities ADD COLUMN run_parts_key TEXT;

-- The member's own correction: 'whole' leads with the whole workout's pace
-- and takes nothing for a walk. Null follows run_parts. It is theirs, never
-- a provider's, so importers neither send nor overwrite it.
ALTER TABLE external_activities ADD COLUMN pace_basis TEXT
  CHECK (pace_basis IS NULL OR pace_basis = 'whole');

CREATE INDEX IF NOT EXISTS idx_external_activities_pace_basis
  ON external_activities (user_id, duplicate_of) WHERE pace_basis IS NOT NULL;
