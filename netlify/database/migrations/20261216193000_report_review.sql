-- Browser identifiers are caller-controlled, so a receipt authorizes only a
-- per-browser suppression and a review request. It cannot authorize a global block.
ALTER TABLE quarantine
  ADD COLUMN expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  ADD COLUMN source text NOT NULL DEFAULT 'legacy_report',
  ADD COLUMN reviewed_at timestamptz,
  ADD CONSTRAINT quarantine_source CHECK (source IN ('legacy_report', 'trusted_review')),
  ADD CONSTRAINT quarantine_review
    CHECK ((source = 'trusted_review') = (reviewed_at IS NOT NULL));

-- Existing global entries predate provenance tracking and therefore expire. A
-- trusted reviewer can create a bounded global quarantine with its own audit data.
CREATE TABLE site_reports (
  visitor text NOT NULL,
  url text NOT NULL,
  request_id uuid NOT NULL,
  reported_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  status text NOT NULL DEFAULT 'pending',
  reviewed_at timestamptz,
  PRIMARY KEY (visitor, url),
  UNIQUE (visitor, request_id),
  CHECK (expires_at > reported_at),
  CHECK (status IN ('pending', 'dismissed', 'quarantined')),
  CHECK ((status = 'pending') = (reviewed_at IS NULL))
);
CREATE INDEX site_reports_review_queue ON site_reports (reported_at)
  WHERE status = 'pending';

CREATE FUNCTION site_quarantined(site text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM quarantine q WHERE q.url = site AND q.expires_at > now()
  );
$$;

CREATE FUNCTION site_suppressed(who text, site text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT site_quarantined(site) OR EXISTS (
    SELECT 1 FROM site_reports r
    WHERE r.visitor = who AND r.url = site
      AND r.status = 'pending' AND r.expires_at > now()
  );
$$;

CREATE OR REPLACE FUNCTION report_site(who text, request_key uuid)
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

  -- A report replaces this receipt's rating without becoming a global vote.
  IF previous IN (-1, 1) THEN
    UPDATE site_scores SET score = score - previous
      WHERE host = substring(site FROM '^https://([^/?#]+)');
  END IF;
  IF previous IS DISTINCT FROM 0 THEN
    UPDATE receipts SET vote = 0 WHERE visitor = who AND request_id = request_key;
  END IF;

  -- A retry of the same receipt is idempotent. A later receipt can reopen a
  -- dismissed or expired report without allowing a client to extend it by retrying.
  INSERT INTO site_reports (visitor, url, request_id)
    VALUES (who, site, request_key)
    ON CONFLICT ON CONSTRAINT site_reports_pkey DO UPDATE SET
      request_id = EXCLUDED.request_id,
      reported_at = EXCLUDED.reported_at,
      expires_at = EXCLUDED.expires_at,
      status = 'pending',
      reviewed_at = NULL
    WHERE site_reports.request_id IS DISTINCT FROM EXCLUDED.request_id;
  RETURN true;
END;
$$;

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
    IF site_suppressed(who, outgoing) THEN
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
  IF site_suppressed(who, incoming) THEN
    RETURN QUERY SELECT 'rejected', NULL::text;
    RETURN;
  END IF;

  -- A visitor who reported the waiting URL cannot consume or remove it. Another
  -- visitor can still receive it, preserving access until independent review.
  IF NOT site_quarantined(current_link.url) AND site_suppressed(who, current_link.url) THEN
    RETURN QUERY SELECT 'suppressed', NULL::text;
    RETURN;
  END IF;

  -- replacement = incoming is a server-only queue recovery signal. Only an
  -- active global quarantine may remove the waiting URL without a handoff.
  IF replacement = incoming THEN
    IF NOT site_quarantined(current_link.url) THEN
      RETURN QUERY SELECT 'retry', NULL::text;
      RETURN;
    END IF;
    UPDATE waiting SET url = incoming, visitor = who, revision = revision + 1, checked_at = now()
      WHERE singleton;
    RETURN QUERY SELECT 'advanced', NULL::text;
    RETURN;
  END IF;

  outgoing := coalesce(replacement, current_link.url);
  IF site_quarantined(outgoing) THEN
    RETURN QUERY SELECT 'retry', NULL::text;
    RETURN;
  END IF;
  IF site_suppressed(who, outgoing) THEN
    RETURN QUERY SELECT 'suppressed', NULL::text;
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
    IF site_suppressed(who, child.destination) THEN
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
      AND NOT site_suppressed(who, d.url)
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
