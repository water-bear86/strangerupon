-- Number only newly earned rewards. Imported history is deduplication data,
-- not a record of who discovered a site or when.
ALTER TABLE receipts ADD COLUMN first_find_number integer;
CREATE TABLE first_find_counter (
  singleton boolean PRIMARY KEY CHECK (singleton),
  last_number integer NOT NULL CHECK (last_number >= 0)
);
INSERT INTO first_find_counter VALUES (true, 0);

DROP FUNCTION exchange_site_reward(text, uuid, text, bigint, text, boolean);

CREATE FUNCTION exchange_site_reward(who text, request_key uuid, incoming text,
  expected_revision bigint, replacement text, from_collection boolean)
RETURNS TABLE(outcome text, destination text, committed boolean, first_find_host text, discovery_number integer)
LANGUAGE plpgsql AS $$
DECLARE
  result record;
  hostname text;
  find_number integer;
BEGIN
  SELECT * INTO STRICT result FROM exchange_site(
    who, request_key, incoming, expected_revision, replacement, from_collection);
  IF result.committed OR result.outcome = 'advanced' THEN
    hostname := substring(incoming FROM '^https://([^/?#]+)');
    IF hostname IS NOT NULL THEN
      INSERT INTO rewarded_site_history VALUES (reward_site_key(hostname)) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        UPDATE first_find_counter SET last_number = last_number + 1
        RETURNING last_number INTO find_number;
      ELSE
        hostname := NULL;
      END IF;
    END IF;
    IF result.committed AND hostname IS NOT NULL THEN
      UPDATE receipts AS r SET first_find_host = hostname, first_find_number = find_number
      WHERE r.visitor = who AND r.request_id = request_key;
    END IF;
  ELSIF result.outcome = 'ok' THEN
    SELECT r.first_find_host, r.first_find_number INTO hostname, find_number FROM receipts AS r
    WHERE r.visitor = who AND r.request_id = request_key;
  END IF;
  RETURN QUERY SELECT result.outcome, result.destination, result.committed, hostname, find_number;
END;
$$;
