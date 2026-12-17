-- The existing singleton remains the newest submission and the lock for all
-- handoffs. Keep its revision and checked_at when saving a link for later.
CREATE TABLE earlier_submissions (
  revision bigint PRIMARY KEY,
  visitor text NOT NULL,
  url text NOT NULL UNIQUE,
  checked_at timestamptz NOT NULL
);

CREATE VIEW swap_queue AS
  SELECT revision, visitor, url, checked_at FROM waiting
  UNION ALL
  SELECT revision, visitor, url, checked_at FROM earlier_submissions;

-- A null visitor belongs to the initial handpicked seed.
CREATE FUNCTION next_queued(who text) RETURNS SETOF swap_queue LANGUAGE sql STABLE AS $$
  SELECT * FROM swap_queue WHERE visitor IS DISTINCT FROM who ORDER BY revision LIMIT 1
$$;

-- Shared rules for "Take me somewhere else" and low-traffic swaps. Exclude
-- every waiting link, even when its submitter's voting receipt has expired.
CREATE FUNCTION collection_picks(who text) RETURNS TABLE(url text, host text) LANGUAGE sql STABLE AS $$
  SELECT d.url, s.host FROM discovery_scores d
    JOIN site_scores s ON s.host = substring(d.url FROM '^https://([^/?#]+)')
  WHERE d.score > 0 AND s.score > 0
    AND NOT EXISTS (SELECT 1 FROM quarantine q WHERE q.url = d.url)
    AND NOT EXISTS (SELECT 1 FROM swap_queue q WHERE q.url = d.url)
    AND NOT EXISTS (
      SELECT 1 FROM receipts r WHERE r.visitor = who AND r.created_at > now() - interval '1 day'
        AND (substring(r.destination FROM '^https://([^/?#]+)') = s.host
             OR r.submitted_host_hash = sha256(convert_to(s.host, 'UTF8')))
    )
$$;

-- First call: sample candidates. Second call: recheck eligibility after moderation
-- and commit one receipt. Neither call holds a lock during any network request.
CREATE OR REPLACE FUNCTION next_discovery(who text, parent_id uuid, reviewed text DEFAULT NULL)
RETURNS TABLE (outcome text, pick_id uuid, pick_url text, issued_at timestamptz)
LANGUAGE plpgsql AS $$
DECLARE
  parent receipts%ROWTYPE;
  child receipts%ROWTYPE;
  candidate text;
  cutoff timestamptz := now() - interval '1 day';
BEGIN
  IF reviewed IS NOT NULL THEN
    -- Serialize the final check with exchange_site so there can be only one open vote.
    PERFORM 1 FROM waiting WHERE singleton FOR UPDATE;
  END IF;
  SELECT * INTO parent FROM receipts
    WHERE visitor = who AND request_id = parent_id AND created_at > cutoff;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'expired', NULL::uuid, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT * INTO child FROM receipts
    WHERE visitor = who AND previous_request_id = parent_id AND created_at > cutoff;
  IF FOUND AND child.vote IS NULL THEN
    IF EXISTS (SELECT 1 FROM quarantine WHERE url = child.destination) THEN
      RETURN QUERY SELECT 'pending', child.request_id, child.destination, child.created_at;
    ELSE
      RETURN QUERY SELECT 'ok', child.request_id, child.destination, child.created_at;
    END IF;
    RETURN;
  END IF;
  IF child.request_id IS NOT NULL OR parent.vote IS NULL OR parent.vote = 0 OR
     EXISTS (SELECT 1 FROM receipts WHERE visitor = who AND created_at > cutoff
             AND (vote IS NULL OR created_at > parent.created_at)) THEN
    RETURN QUERY SELECT 'stale', NULL::uuid, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  FOR candidate IN
    SELECT p.url FROM collection_picks(who) p
    WHERE reviewed IS NULL OR p.url = reviewed
    ORDER BY random() LIMIT 3
  LOOP
    IF reviewed IS NULL THEN
      RETURN QUERY SELECT 'candidate', NULL::uuid, candidate, NULL::timestamptz;
    ELSE
      INSERT INTO receipts (visitor, request_id, destination, previous_request_id)
        VALUES (who, gen_random_uuid(), candidate, parent_id)
        RETURNING * INTO child;
      RETURN QUERY SELECT 'ok', child.request_id, child.destination, child.created_at;
      RETURN;
    END IF;
  END LOOP;
END;
$$;

-- Six arguments distinguish this path from the previous deployment's five-
-- argument function. Only a new committed receipt should count as a conversion.
CREATE FUNCTION exchange_site(who text, request_key uuid, incoming text,
  expected_revision bigint, replacement text, from_collection boolean)
RETURNS TABLE(outcome text, destination text, committed boolean) LANGUAGE plpgsql AS $$
DECLARE
  newest waiting%ROWTYPE;
  chosen swap_queue%ROWTYPE;
  outgoing text;
BEGIN
  SELECT * INTO STRICT newest FROM waiting WHERE singleton FOR UPDATE;
  SELECT r.destination INTO outgoing FROM receipts r WHERE r.visitor = who
    AND r.request_id = request_key AND r.created_at > now() - interval '1 day';
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM quarantine WHERE url = outgoing) THEN
      RETURN QUERY SELECT 'unavailable', NULL::text, false;
    ELSE
      RETURN QUERY SELECT 'ok', outgoing, false;
    END IF;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM receipts WHERE visitor = who AND vote IS NULL
             AND created_at > now() - interval '1 day') THEN
    RETURN QUERY SELECT 'vote', NULL::text, false;
    RETURN;
  END IF;
  IF newest.revision IS DISTINCT FROM expected_revision THEN
    RETURN QUERY SELECT 'retry', NULL::text, false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM quarantine WHERE url = incoming) THEN
    RETURN QUERY SELECT 'rejected', NULL::text, false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM swap_queue WHERE url = incoming) THEN
    RETURN QUERY SELECT 'duplicate', NULL::text, false;
    RETURN;
  END IF;

  -- Same revision implies the same oldest eligible link as before review.
  SELECT * INTO chosen FROM next_queued(who);
  outgoing := coalesce(replacement, chosen.url);
  IF outgoing IS NULL OR outgoing = incoming
     OR EXISTS (SELECT 1 FROM quarantine WHERE url = outgoing)
     OR (replacement IS NOT NULL AND EXISTS (SELECT 1 FROM swap_queue WHERE url = outgoing))
     OR (from_collection AND NOT EXISTS (SELECT 1 FROM collection_picks(who) p WHERE p.url = outgoing)) THEN
    RETURN QUERY SELECT 'retry', NULL::text, false;
    RETURN;
  END IF;

  DELETE FROM receipts WHERE created_at <= now() - interval '1 day';
  IF chosen.revision IS DISTINCT FROM newest.revision THEN
    -- If only this visitor's links were pending, consume none of them. If
    -- an older link was selected, remove just that one and retain the newest.
    DELETE FROM earlier_submissions WHERE revision = chosen.revision;
    INSERT INTO earlier_submissions (revision, visitor, url, checked_at)
      VALUES (newest.revision, newest.visitor, newest.url, newest.checked_at);
  END IF;
  INSERT INTO receipts (visitor, request_id, destination) VALUES (who, request_key, outgoing);
  UPDATE waiting SET url = incoming, visitor = who, revision = revision + 1, checked_at = now()
    WHERE singleton;
  RETURN QUERY SELECT 'ok', outgoing, true;
END;
$$;
