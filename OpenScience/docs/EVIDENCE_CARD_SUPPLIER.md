# Existing evidence-card supplier

Platform topic zones retain their current IDs, canonical URLs, definitions and follows. The optional MySQL adapter supplies existing published cards through the topic-card port; it does not restore the retired native card writer or copy source cards into PostgreSQL.

## Connection

Install the locked server dependencies, then mount an owner-readable (0600) JSON connection file into the **control plane only**. Its fields are `host`, `port` (default 3306), `user`, `password`, and `database`. Driver options in the file are ignored. Prefer an account restricted to SELECT on the source tables when the database operator provides one.

Set `OPEN_SCIENCE_EVIDENCE_CARD_PROVIDER=external` and `OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_CREDENTIALS_FILE` to that mounted file. The optional `deploy/web/docker-compose.evidence-cards.yml` overlay mounts `deploy/web/secrets/evidence-cards-mysql.json` at the expected container path. Keep that file outside version control. No secret is included in API responses, runtime mounts or frontend configuration.

The adapter reads `evidence_card`, `evidence_info`, `evidence_card_info_relation`, and `evidence_topic`. A relation or legacy `info_id` connects a card to its published, nondeleted information row. Both parent topics must be public, published and nondeleted; the card must have normal status. Every list and detail request rereads these conditions, including when a relevance decision is cached.

## Matching and reading

1. Recall requires every keyword group from the existing zone definition to match the card title or linked information title. Aliases within a group are alternatives. Explicit exclusion terms remove candidates; source body background mentions do not recall cards.
2. The existing frontier editor's topic judge applies the zone's scope, inclusion and exclusion conditions to the supplied title and conclusion. Only `core` decisions appear as cards. `related`, `out`, missing and failed decisions do not become matches. The editorial budget and model metering are shared with Frontier.
3. Relevance decisions and short reasons are cached in the control-plane database against the zone definition, source-card version and judge version. These are associations, not copies of the evidence. A source change or rule change requires a fresh decision. Source visibility is never supplied by this cache.
4. `GET /api/frontier/zones/:zoneId/source-cards/:cardId` authenticates the reader, resolves their visible zone, and rechecks source scope and relevance. The read-only page at `/app/frontier/zones/:zoneId/source-cards/:cardId` displays supplied conclusions, structured sections, source links and the matching reason. It offers no legacy editing, comments or review writes.

Quality scores are not converted into GRADE or another certainty scheme. Source count means distinct usable reference URLs, not studies, participants or joined database rows. Source JSON is bounded at 2 MiB and projected through known section fields; embedded chart code, question widgets, PDF extracts and source-user identities are excluded. Malformed or oversized bodies retain a readable conclusion and explicitly report unavailable body content.

## Current limits

Each zone reads at most the newest 50 lexical candidates per request before relevance filtering. The displayed list is a bounded selection, not a total source-card count. A missing supplier leaves the existing feed usable; a detail read failure returns a generic retryable error. The current source has no explicit card-revision or clinical-certainty contract, so content hashes identify revisions and certainty remains unset.

This integration does not complete the full official classification datasets, R1–R6 analysis, NRDL comparisons, conference linkage, or policy intelligence. Those require their respective source contracts and verifiable source data; existing cards alone do not establish those capabilities.
