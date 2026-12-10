/** Bounded decision-only cache; source content and visibility are never persisted here. */
export const EVIDENCE_CARD_MATCHES_SQL = `
CREATE TABLE IF NOT EXISTS evimed_frontier.evidence_card_matches (
  cache_key char(64) PRIMARY KEY,
  zone_id text NOT NULL,
  card_id varchar(20) NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('core', 'related', 'out')),
  reason varchar(600) NOT NULL,
  judged_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS evidence_card_matches_judged_at ON evimed_frontier.evidence_card_matches (judged_at DESC);
`;
