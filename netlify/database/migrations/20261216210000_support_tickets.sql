-- The internal reference is never a claim credential. Keep the quarantine URL in
-- quarantine only. A digest lets an authorized operator match it if necessary.
CREATE TABLE support_tickets (
  reference text PRIMARY KEY DEFAULT ('SU-' || upper(left(replace(gen_random_uuid()::text, '-', ''), 12))),
  request_hash text UNIQUE NOT NULL,
  followup_hash text UNIQUE,
  discord_user text,
  discord_username text,
  discord_linked_at timestamptz,
  category text NOT NULL CHECK (category IN ('problem','rejection','suggestion','unsafe','scam','adult','child_safety')),
  message text,
  link_hash bytea,
  site_host text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (category IN ('problem','rejection','suggestion') AND link_hash IS NULL AND site_host IS NULL
      AND message IS NOT NULL AND char_length(trim(message)) BETWEEN 1 AND 1500)
    OR (category IN ('unsafe','scam','adult','child_safety') AND link_hash IS NOT NULL AND message IS NULL)
  )
);
CREATE INDEX ticket_queue ON support_tickets (status, created_at);

-- One owner, one paired device, one live session. The bootstrap code cannot
-- replace a credential. Only a new signed assertion can start a session.
CREATE TABLE ticket_owner (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  credential_id text NOT NULL,
  public_key text NOT NULL,
  sign_count bigint NOT NULL CHECK (sign_count >= 0),
  session_hash text,
  session_until timestamptz
);

CREATE TABLE ticket_challenges (
  challenge text PRIMARY KEY,
  enrolling boolean NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '2 minutes'
);

-- A site ticket and its block commit together. The existing report function
-- locks the receipt, checks ownership and expiry, and undoes any prior vote.
CREATE FUNCTION file_site_ticket(who text, receipt_id uuid, reason text, dedup text, proof text)
RETURNS TABLE(ticket_ref text, is_new boolean, claimable boolean) LANGUAGE plpgsql AS $$
DECLARE
  site text;
  ref text;
BEGIN
  IF NOT report_site(who, receipt_id) THEN RETURN; END IF;
  SELECT destination INTO STRICT site FROM receipts
    WHERE visitor = who AND request_id = receipt_id;
  INSERT INTO support_tickets (request_hash, category, link_hash, site_host, followup_hash)
    VALUES (dedup, reason, sha256(convert_to(site, 'UTF8')), substring(site FROM '^https://([a-zA-Z0-9.-]+)'), proof)
    ON CONFLICT (request_hash) DO NOTHING RETURNING reference INTO ref;
  IF FOUND THEN
    RETURN QUERY SELECT ref, true, proof IS NOT NULL;
  ELSE
    RETURN QUERY SELECT reference, false, followup_hash IS NOT NULL AND discord_user IS NULL
      FROM support_tickets WHERE request_hash = dedup;
  END IF;
END;
$$;
