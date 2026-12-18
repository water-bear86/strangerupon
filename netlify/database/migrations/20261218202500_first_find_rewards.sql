-- Remember site identity, not contributor or submitted URL. Treat bare and www
-- hosts as one site, and use the reviewed URL after redirects.
CREATE FUNCTION reward_site_key(hostname text) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT sha256(convert_to(regexp_replace(rtrim(lower(hostname), '.'), '^www\.', ''), 'UTF8'));
$$;

-- Save only the card's hostname on the existing expiring swap receipt so a
-- dropped response cannot strand the reward. No new durable identity linkage.
ALTER TABLE receipts ADD COLUMN first_find_host text;

CREATE TABLE rewarded_site_history (site_key bytea PRIMARY KEY);

INSERT INTO rewarded_site_history (site_key)
SELECT reward_site_key(hostname) FROM (
  SELECT host AS hostname FROM site_scores
  UNION ALL
  SELECT substring(url FROM '^https://([^/?#]+)') FROM swap_queue
  UNION ALL
  SELECT substring(destination FROM '^https://([^/?#]+)') FROM receipts
  UNION ALL
  SELECT substring(url FROM '^https://([^/?#]+)') FROM quarantine
  UNION ALL
  SELECT unnest(ARRAY['firstsounds.org', 'gutenberg.org', 'fourmilab.ch'])
) AS existing_sites WHERE hostname IS NOT NULL
ON CONFLICT DO NOTHING;

-- The original exchange handles queue locking, deduplication, and moderation
-- state. Claim the reward in the same transaction, only after acceptance.
CREATE FUNCTION exchange_site_reward(who text, request_key uuid, incoming text,
  expected_revision bigint, replacement text, from_collection boolean)
RETURNS TABLE(outcome text, destination text, committed boolean, first_find_host text)
LANGUAGE plpgsql AS $$
DECLARE
  result record;
  hostname text;
BEGIN
  SELECT * INTO STRICT result FROM exchange_site(
    who, request_key, incoming, expected_revision, replacement, from_collection);
  IF result.committed OR result.outcome = 'advanced' THEN
    hostname := substring(incoming FROM '^https://([^/?#]+)');
    IF hostname IS NOT NULL THEN
      INSERT INTO rewarded_site_history VALUES (reward_site_key(hostname)) ON CONFLICT DO NOTHING;
      IF NOT FOUND THEN hostname := NULL; END IF;
    END IF;
    IF result.committed AND hostname IS NOT NULL THEN
      UPDATE receipts AS r SET first_find_host = hostname
      WHERE r.visitor = who AND r.request_id = request_key;
    END IF;
  ELSIF result.outcome = 'ok' THEN
    SELECT r.first_find_host INTO hostname FROM receipts AS r
    WHERE r.visitor = who AND r.request_id = request_key;
  END IF;
  RETURN QUERY SELECT result.outcome, result.destination, result.committed, hostname;
END;
$$;
