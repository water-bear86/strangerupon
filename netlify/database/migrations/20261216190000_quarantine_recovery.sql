-- If every reviewed recovery site is unavailable, a quarantined waiting link
-- must still be removable without being handed to the next visitor.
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

  -- replacement = incoming is a server-only queue recovery signal. Recheck
  -- the quarantine under the row lock, advance, and create no handoff receipt.
  IF replacement = incoming THEN
    IF NOT EXISTS (SELECT 1 FROM quarantine WHERE url = current_link.url) THEN
      RETURN QUERY SELECT 'retry', NULL::text;
      RETURN;
    END IF;
    UPDATE waiting SET url = incoming, visitor = who, revision = revision + 1, checked_at = now()
      WHERE singleton;
    RETURN QUERY SELECT 'advanced', NULL::text;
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
