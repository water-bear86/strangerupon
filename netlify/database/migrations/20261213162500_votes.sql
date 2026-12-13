-- NULL awaits a decision, 0 clears a receipt without voting, ±1 casts a vote.
-- Existing browsers retain only the most recent receipt. Don't require them
-- to go back and clear old swaps they can no longer see.
ALTER TABLE receipts ADD COLUMN vote smallint DEFAULT 0 CHECK (vote IN (-1, 0, 1));
ALTER TABLE receipts ALTER COLUMN vote DROP DEFAULT;

WITH latest AS (
  SELECT DISTINCT ON (visitor) visitor, request_id, destination
  FROM receipts
  WHERE created_at > now() - interval '1 day'
  ORDER BY visitor, created_at DESC, request_id DESC
)
UPDATE receipts r SET vote = NULL
FROM latest l
WHERE r.visitor = l.visitor AND r.request_id = l.request_id
  AND NOT EXISTS (SELECT 1 FROM quarantine WHERE url = l.destination);

CREATE TABLE site_scores (
  host text PRIMARY KEY,
  score bigint NOT NULL
);

CREATE FUNCTION vote_site(who text, request_key uuid, choice smallint)
RETURNS TABLE (host text, vote smallint, score text) LANGUAGE plpgsql AS $$
DECLARE
  hostname text;
  previous smallint;
BEGIN
  IF choice IS NULL OR choice NOT IN (-1, 1) THEN RETURN; END IF;

  -- The destination is a canonical HTTPS URL from the handoff. Serialize
  -- edits to the same receipt and use only the change in its contribution.
  SELECT substring(r.destination FROM '^https://([^/?#]+)'), r.vote
    INTO hostname, previous
    FROM receipts r
    WHERE r.visitor = who AND r.request_id = request_key
      AND r.created_at > now() - interval '1 day'
    FOR UPDATE;
  IF NOT FOUND OR hostname IS NULL OR previous = 0 THEN RETURN; END IF;

  IF previous IS DISTINCT FROM choice THEN
    UPDATE receipts SET vote = choice
      WHERE visitor = who AND request_id = request_key;
    INSERT INTO site_scores (host, score) VALUES (hostname, choice - coalesce(previous, 0))
      ON CONFLICT ON CONSTRAINT site_scores_pkey
      DO UPDATE SET score = site_scores.score + EXCLUDED.score;
  END IF;

  RETURN QUERY SELECT s.host, choice, s.score::text FROM site_scores s WHERE s.host = hostname;
END;
$$;

CREATE FUNCTION report_site(who text, request_key uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  site text;
  previous smallint;
BEGIN
  SELECT r.destination, r.vote INTO site, previous
    FROM receipts r
    WHERE r.visitor = who AND r.request_id = request_key
      AND r.created_at > now() - interval '1 day'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- A report replaces a rating, but does not count against a site.
  IF previous IN (-1, 1) THEN
    UPDATE site_scores SET score = score - previous
      WHERE host = substring(site FROM '^https://([^/?#]+)');
  END IF;
  IF previous IS DISTINCT FROM 0 THEN
    UPDATE receipts SET vote = 0 WHERE visitor = who AND request_id = request_key;
  END IF;
  INSERT INTO quarantine (url) VALUES (site)
    ON CONFLICT (url) DO UPDATE SET reported_at = now() WHERE previous IS DISTINCT FROM 0;
  RETURN true;
END;
$$;

-- Preserve idempotent retries, then check the gate while holding the same
-- row lock as the handoff, even if another swap finished during moderation.
CREATE OR REPLACE FUNCTION exchange_site(who text, request_key uuid, incoming text,
                             expected_revision bigint, replacement text)
RETURNS TABLE (outcome text, destination text) LANGUAGE plpgsql AS $$
DECLARE
  current_link waiting%ROWTYPE;
  outgoing text;
BEGIN
  SELECT * INTO STRICT current_link FROM waiting WHERE singleton FOR UPDATE;
  DELETE FROM receipts WHERE created_at < now() - interval '1 day';
  SELECT r.destination INTO outgoing FROM receipts r
    WHERE r.visitor = who AND r.request_id = request_key;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM quarantine WHERE url = outgoing) THEN
      RETURN QUERY SELECT 'unavailable', NULL::text;
    ELSE
      RETURN QUERY SELECT 'ok', outgoing;
    END IF;
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM receipts r
    WHERE r.visitor = who AND r.vote IS NULL AND r.created_at > now() - interval '1 day'
  ) THEN
    RETURN QUERY SELECT 'vote', NULL::text;
    RETURN;
  END IF;
  IF current_link.visitor = who THEN
    RETURN QUERY SELECT 'wait', NULL::text;
    RETURN;
  END IF;
  IF current_link.revision <> expected_revision THEN
    RETURN QUERY SELECT 'retry', NULL::text;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM quarantine WHERE url = incoming) THEN
    RETURN QUERY SELECT 'rejected', NULL::text;
    RETURN;
  END IF;
  outgoing := coalesce(replacement, current_link.url);
  IF EXISTS (SELECT 1 FROM quarantine WHERE url = outgoing) THEN
    RETURN QUERY SELECT 'retry', NULL::text;
    RETURN;
  END IF;
  IF outgoing = incoming THEN
    RETURN QUERY SELECT 'duplicate', NULL::text;
    RETURN;
  END IF;

  INSERT INTO receipts (visitor, request_id, destination) VALUES (who, request_key, outgoing);
  UPDATE waiting SET url = incoming, visitor = who, revision = revision + 1, checked_at = now()
    WHERE singleton;
  RETURN QUERY SELECT 'ok', outgoing;
END;
$$;
