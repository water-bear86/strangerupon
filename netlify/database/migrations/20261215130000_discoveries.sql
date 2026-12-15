-- A discovery has its own ordinary voting receipt, but never advances the swap chain.
-- One voted receipt can open at most one next site, even on a double tap.
ALTER TABLE receipts ADD COLUMN previous_request_id uuid,
  ADD COLUMN submitted_host_hash bytea,
  ADD UNIQUE (visitor, previous_request_id);

-- Record only a digest on the short-lived receipt so that after the queue advances
-- a visitor doesn't immediately get their own submission back as a recommendation.
CREATE FUNCTION remember_submission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE receipts SET submitted_host_hash =
    sha256(convert_to(substring(NEW.url FROM '^https://([^/?#]+)'), 'UTF8'))
    WHERE visitor = NEW.visitor AND vote IS NULL AND previous_request_id IS NULL
      AND created_at > now() - interval '1 day';
  RETURN NEW;
END;
$$;
CREATE TRIGGER remember_submission AFTER UPDATE OF revision ON waiting
  FOR EACH ROW WHEN (NEW.revision <> OLD.revision) EXECUTE FUNCTION remember_submission();

-- Keep a signed balance per exact URL, independent of the public hostname score.
-- Neither voter nor submitter is recorded here. Only positive entries retain a URL.
CREATE TABLE discovery_scores (
  link_hash bytea PRIMARY KEY,
  score bigint NOT NULL,
  url text,
  CHECK ((score > 0) = (url IS NOT NULL))
);

INSERT INTO discovery_scores (link_hash, score, url)
SELECT sha256(convert_to(destination, 'UTF8')), sum(vote),
       CASE WHEN sum(vote) > 0 THEN destination END
FROM receipts
WHERE vote IN (-1, 1) AND created_at > now() - interval '1 day'
GROUP BY destination;

-- Votes, changed votes and reports update the collection in the same transaction.
-- Expiring the receipt leaves the anonymous score intact.
CREATE FUNCTION score_discovery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  delta smallint := coalesce(NEW.vote, 0) - coalesce(OLD.vote, 0);
BEGIN
  INSERT INTO discovery_scores AS d (link_hash, score, url)
    VALUES (sha256(convert_to(NEW.destination, 'UTF8')), delta,
            CASE WHEN delta > 0 THEN NEW.destination END)
    ON CONFLICT (link_hash) DO UPDATE SET
      score = d.score + delta,
      url = CASE WHEN d.score + delta > 0 THEN NEW.destination END;
  RETURN NEW;
END;
$$;
CREATE TRIGGER score_discovery AFTER UPDATE OF vote ON receipts
  FOR EACH ROW WHEN (OLD.vote IS DISTINCT FROM NEW.vote) EXECUTE FUNCTION score_discovery();

-- First call: sample candidates. Second call: recheck eligibility after moderation
-- and commit one receipt. Neither call holds a lock during any network request.
CREATE FUNCTION next_discovery(who text, parent_id uuid, reviewed text DEFAULT NULL)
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
    SELECT d.url FROM discovery_scores d
      JOIN site_scores s ON s.host = substring(d.url FROM '^https://([^/?#]+)')
    WHERE d.score > 0 AND s.score > 0 AND (reviewed IS NULL OR d.url = reviewed)
      AND NOT EXISTS (SELECT 1 FROM quarantine WHERE url = d.url)
      AND NOT EXISTS (SELECT 1 FROM waiting WHERE url = d.url)
      AND NOT EXISTS (
        SELECT 1 FROM receipts r WHERE r.visitor = who AND r.created_at > cutoff
          AND (substring(r.destination FROM '^https://([^/?#]+)') = s.host
               OR r.submitted_host_hash = sha256(convert_to(s.host, 'UTF8')))
      )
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
