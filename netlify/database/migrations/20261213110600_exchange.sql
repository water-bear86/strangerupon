-- One public chain. A visitor's random browser ID is hashed before it reaches the database.
CREATE TABLE waiting (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 1,
  visitor text,
  url text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO waiting (url, checked_at) VALUES ('https://www.firstsounds.org/', '-infinity');

CREATE TABLE receipts (
  visitor text NOT NULL,
  request_id uuid NOT NULL,
  destination text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visitor, request_id)
);
CREATE INDEX receipt_expiry ON receipts (created_at);

CREATE TABLE quarantine (
  url text PRIMARY KEY,
  reported_at timestamptz NOT NULL DEFAULT now()
);

-- Never hold the row lock while doing network or model calls. A stale
-- revision asks the caller to re-read the latest link before exchanging.
CREATE FUNCTION exchange_site(who text, request_key uuid, incoming text,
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
