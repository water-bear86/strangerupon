CREATE TABLE page_hits (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  hits bigint NOT NULL DEFAULT 0 CHECK (hits >= 0)
);

INSERT INTO page_hits DEFAULT VALUES;
