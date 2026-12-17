-- Extend quarantine recovery to the six-argument, multi-link queue.
CREATE OR REPLACE FUNCTION exchange_site(who text, request_key uuid, incoming text,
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
  -- The server passes the reviewed submission as its own replacement solely
  -- for recovery. Never issue a receipt or count a conversion on this path.
  IF replacement = incoming THEN
    IF from_collection OR NOT EXISTS (SELECT 1 FROM quarantine WHERE url = chosen.url) THEN
      RETURN QUERY SELECT 'retry', NULL::text, false;
      RETURN;
    END IF;
    outgoing := NULL;
  ELSIF outgoing IS NULL OR outgoing = incoming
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
  IF outgoing IS NOT NULL THEN
    INSERT INTO receipts (visitor, request_id, destination) VALUES (who, request_key, outgoing);
  END IF;
  UPDATE waiting SET url = incoming, visitor = who, revision = revision + 1, checked_at = now()
    WHERE singleton;
  IF outgoing IS NULL THEN
    RETURN QUERY SELECT 'advanced', NULL::text, false;
  ELSE
    RETURN QUERY SELECT 'ok', outgoing, true;
  END IF;
END;
$$;
