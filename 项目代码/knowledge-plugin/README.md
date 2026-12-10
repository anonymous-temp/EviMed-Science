# EviMed knowledge-source plugin

One independent service between the outside world and the EviMed platform for *knowledge* sources
(journals, PubMed/Europe PMC streams, regulators, trial registries, societies, media, AI news):
the source registry, scheduling, protected fetching, parsing, normalisation, per-source
de-duplication, on-demand enrichment and source health. The platform pulls from it over one HTTP
contract and never reaches a source itself; the plugin never calls the platform, stores no user
data and makes no content-generating model call (plan `docs/superpowers/specs/2026-09-21-frontier-feed-medical-aihot-plan.md`, chapter 14).

## The contract

`contract/knowledge-plugin-openapi.yaml` (v1.7.0, normative; a vendored copy of the plan's file,
kept byte-identical by a test while this lives in the monorepo). Paths: `/v1/manifest`,
`/v1/health` (no token), `/v1/sources[/{id}]`, `POST /v1/leads` (1.6.0), `/v1/hot-lists` (1.7.0), `/v1/entries?after=<seq>` (the stream, ascending
`seq`), `/v1/entries/{id}`, `/v1/entries/{id}/text` (on-demand abstract and enrichment),
`POST /v1/entries/{id}/refresh`, `/v1/media/{id}` (1.5.0: a stored image's bytes), `/v1/lookups` (empty in batch 1;
`POST` answers 501).
Bearer token from a file; errors are `{code, message, retryable, details?}`.

Chinese provincial sources include the publishing organization's `province` code in source
responses, alongside `region: CN`. Use `GET /v1/sources?province=JS` to list Jiangsu sources.
National sources omit `province`. The entry stream identifies its publisher with `source_id`.
The code-to-name mapping lives in `knowledge_plugin/provinces.py`.

## Run it locally

```bash
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r requirements-dev.txt -e .
python -c "import secrets; print(secrets.token_urlsafe(32))" > /tmp/kp.token && chmod 600 /tmp/kp.token
KNOWLEDGE_PLUGIN_DATABASE_URL=postgresql://postgres@127.0.0.1:55433/evimed_knowledge_dev \
KNOWLEDGE_PLUGIN_TOKEN_FILE=/tmp/kp.token \
KNOWLEDGE_PLUGIN_CONTACT_EMAIL_FILE=/path/to/contact.email \
KNOWLEDGE_PLUGIN_PORT=18080 \
  .venv/bin/python -m knowledge_plugin serve
curl -s localhost:18080/v1/health
curl -s -H "Authorization: Bearer $(cat /tmp/kp.token)" 'localhost:18080/v1/entries?after=0&limit=5'
```

Exits: `direct`/`api` (pinned connections from this host) and `browser` (a headless Chromium over CDP;
one context per poll; every request outside the source's `allowed_hosts` aborted). No exit leaves the
host's network: a source the Beijing host cannot read on either is off with `probe_beijing_unreachable`
or `probe_beijing_refused`, and the registry refuses any other exit name (`bridge`, WeChat's, is not
built). A missing exit or key is the deployment's gap, not the source's failure: those sources wait and
`/v1/health` names the exit `unconfigured`. For the browser locally: `chrome --headless --remote-debugging-port=9222
--user-data-dir=/tmp/kp-chrome` and `KNOWLEDGE_PLUGIN_BROWSER_CDP_URL=http://127.0.0.1:9222`;
`python -m knowledge_plugin.browser render <url> --wait <css>` prints a rendered page (fixtures).

`python -m knowledge_plugin.probe --egress browser` (or `--source <id>`, repeatable, enabled or not)
reads the sources once through their own exit — plan, protected fetch, parse — and prints one JSON line
each, writing nothing: the production check of what answers the Beijing host (the regulators behind the
browser, a disabled row before it is switched on), run inside the plugin container.

The database must exist; the schema (`knowledge_plugin/schema.sql`) is applied at every start,
idempotently, behind an advisory lock. `python -m knowledge_plugin migrate` applies it alone;
`python -m knowledge_plugin check-registry` validates the registry and each enabled row against
its adapter without a database.

The image: `docker build --build-arg PYTHON_BASE_IMAGE=… --build-arg PIP_INDEX_URL=… --build-arg PLUGIN_BUILD=<rev> .`
(runs as uid 10002, read-only root filesystem friendly, healthcheck on `/v1/health`, port 8080).

## Environment

| variable | default | meaning |
|---|---|---|
| `KNOWLEDGE_PLUGIN_DATABASE_URL` | — (required) | libpq URL of the plugin's own database, without the password |
| `KNOWLEDGE_PLUGIN_DATABASE_PASSWORD_FILE` | unset | the role's password, by path |
| `KNOWLEDGE_PLUGIN_TOKEN_FILE` | unset | the bearer token (0600 file, shared with the platform); unset = every request refused |
| `KNOWLEDGE_PLUGIN_CONTACT_EMAIL_FILE` / `KNOWLEDGE_PLUGIN_CONTACT_EMAIL` | unset | the `mailto:` in the `EviMedBot/1.0` User-Agent (file wins); never logged |
| `KNOWLEDGE_PLUGIN_NCBI_KEY_FILE`, `KNOWLEDGE_PLUGIN_OPENFDA_KEY_FILE` | unset | optional keys; absent or empty = anonymous rate (NCBI 0.4 s, openFDA 300/day) |
| `KNOWLEDGE_PLUGIN_EVIMED_API_KEY_FILE` | unset | the team's EviMed evidence API key, sent as `Authorization: Bearer` on its API path only (the `evimed-api` scans); unset = those sources wait |
| `KNOWLEDGE_PLUGIN_ELSEVIER_KEY_FILE` | unset | an Elsevier API key, sent as `X-ELS-APIKey` to `api.elsevier.com` only; the paper text chain then asks Elsevier's Article Retrieval API for the abstracts of its DOIs (`enrich/elsevier.py`); unset = never asked |
| `KNOWLEDGE_PLUGIN_BROWSER_CDP_URL` / `KNOWLEDGE_PLUGIN_BROWSER_TIMEOUT_S` | unset / `60` | the `browser` exit: `http://frontier-browser:9222` (resolved to an IP: Chromium refuses a non-IP Host); unset = browser sources wait |
| `EVIMED_EVIDENCE_FEED_URL` | unset (the EviMed compose overlay defaults it to `$OPEN_SCIENCE_PUBLIC_URL` + the evidence base path + `/feed.json`) | the platform's own evidence feed (`https://<platform>/evidence/feed.json`), read as the source `evimed-evidence` (`platform_produced`, contract 1.3.0); unset = the source loads disabled (`feed_url_unset`) and nothing is polled. It must be the address the platform links its cards on, a public one: only the cards on the host the feed was read from are handed on, and the fetcher reaches global addresses only, so a compose-internal service name does not work. A platform whose public evidence pages are off answers the feed 404 `evidence_public_not_enabled`, which reads as an empty feed, not a failure |
| `EVIMED_SOURCE_REQUESTS_URL` | unset | optional public HTTPS JSON source wish list, pulled daily through protected fetching; only supported AI discovery readers on plugin-approved scholarly hosts are admitted, existing exclusions preserved |
| `KNOWLEDGE_PLUGIN_CRAWL` | `1` | `0` serves the stored stream without crawling |
| `KNOWLEDGE_PLUGIN_DISCOVERY` | `1` | `0` stops automatic source discovery and the source lifecycle (`discovery.py`, `lifecycle.py`) |
| `KNOWLEDGE_PLUGIN_DISCOVERY_CAPS` | unset | the daily validations per candidate line, `line=n,…` over the defaults (`outbound=60,journal=25,directory=30,hot-origin=15,social=20,request=25,readmit=30,lead=20`) |
| `KNOWLEDGE_PLUGIN_DISCOVERY_OUTBOUND_PAGES` | `120` | article pages the outbound line reads a day to find the sites they link to |
| `KNOWLEDGE_PLUGIN_LEADS` | `1` | `0` reads no leads and answers `POST /v1/leads` 501 (contract 1.6.0, `leads.py`) |
| `KNOWLEDGE_PLUGIN_LEADS_DAILY` | `600` | addresses `POST /v1/leads` accepts a Shanghai day; past it, `capped` |
| `KNOWLEDGE_PLUGIN_HOT_LISTS` | `1` | `0` reads no hot lists and answers `GET /v1/hot-lists` 501 (contract 1.7.0, `hotlists.py`) |
| `KNOWLEDGE_PLUGIN_HOT_LISTS_INTERVAL_S` | `1800` | seconds between two rounds of the hot lists (300–86400) |
| `KNOWLEDGE_PLUGIN_HOT_LISTS_BOARDS` | unset | the boards read, a comma list of `baidu`, `toutiao`, `weibo`, `wikipedia-en`, `google-trends`; unset is `baidu,toutiao,weibo` (mainland China does not reach the other two), an unknown name refuses to start |
| `KNOWLEDGE_PLUGIN_PORT` / `KNOWLEDGE_PLUGIN_HOST` | `8080` / `0.0.0.0` | listen address |
| `KNOWLEDGE_PLUGIN_REGISTRY` | `registry/sources.json` | the runtime registry file (watched; re-synced on change) |
| `KNOWLEDGE_PLUGIN_CONCURRENCY` / `KNOWLEDGE_PLUGIN_TEXT_CONCURRENCY` | `4` / `2` | parallel polls / enrichments |
| `KNOWLEDGE_PLUGIN_BUILD` | `dev` | shown as `manifest.plugin.build` (the image sets it from `PLUGIN_BUILD`) |
| `KNOWLEDGE_PLUGIN_LOG_LEVEL` | `INFO` | log lines carry URLs without their query string |
| `KNOWLEDGE_PLUGIN_SOCIALDATA_KEY_FILE` | unset | X through SocialData (`Authorization: Bearer`, added by the transport); unset or empty = no X |
| `KNOWLEDGE_PLUGIN_SOCIALDATA_DAILY_USD` | `5` | the day's cap (Asia/Shanghai day) at `objects × US$0.0002`; reached = X waits until the next day |
| `KNOWLEDGE_PLUGIN_DAJIALA_KEY_FILE` | unset | WeChat official accounts through Dajiala (its `key` query parameter, added by the transport); unset = no WeChat |
| `KNOWLEDGE_PLUGIN_DAJIALA_DAILY_CNY` | `90` | the day's cap at Dajiala's own `cost_money`; reached = WeChat waits until the next day |
| `KNOWLEDGE_PLUGIN_SOCIAL_CRAWL_URL` | unset | the GEO module's six-platform crawler (production: the platform's `OPEN_SCIENCE_GEO_SOCIAL_URL`); unset = no monitoring |
| `KNOWLEDGE_PLUGIN_SOCIAL_CRAWL_KEY_FILE` / `KNOWLEDGE_PLUGIN_SOCIAL_CRAWL_ALLOW_PLAINTEXT` | unset / `false` | rotating Bearer key file for `/api/jobs`; explicitly enable plaintext only for an approved HTTP collector endpoint |
| `KNOWLEDGE_PLUGIN_SOCIAL_CRAWL_DAILY` / `KNOWLEDGE_PLUGIN_SOCIAL_CRAWL_TIMEOUT_S` | `120` / `150` | crawler requests a day, spread evenly; one request's deadline |
| `KNOWLEDGE_PLUGIN_MEDIA_DIR` / `KNOWLEDGE_PLUGIN_MEDIA_CAP_MB` | unset / `3072` | the media store's writable volume and its cap (least recently served evicted first); unset = no images stored |
| `KNOWLEDGE_PLUGIN_MEDIA_PAGE_ENRICHMENT` | `false` | operator opt-in for extracting images from original article HTML and queuing missing original-page images on `/text`; record-supplied RSS/API images are independent |
| `KNOWLEDGE_PLUGIN_MEDIA_DAILY` / `KNOWLEDGE_PLUGIN_MEDIA_PER_TICK` | `120` / `2` | media recovery jobs per Shanghai day and per minute; `0` disables that path; shared by the worker and the exact-entry CLI |
| `KNOWLEDGE_PLUGIN_SOCIAL_REGISTRY` | `social-sources.json` beside the registry | the social sources' registry file |

WeChat entries keep the supplied article cover first, followed by images from `article_detail`'s original HTML
(`content_multi_text`, falling back to `content`). Only WeChat image CDN addresses are admitted; the existing protected
media store downloads and validates their bytes. Duplicate URLs and identical images are collapsed, with at most eight
images per entry. Subscription reads, submitted WeChat links and requested text refreshes share this path; refreshes that
add images redeliver the entry so the platform sees them. No extra provider call is made just to collect pictures.
An already-stored WeChat article without images can also use the cover returned by the next ordinary `post_history`
response; its text is not bought again. RSS/Atom readers retain image `media:content`, Atom `content[type^="image/"][src]`, image enclosures,
`media:thumbnail`, and images inside that item's own HTML. Explicit API image fields use the same internal candidates.
For Crossref-indexed journals with configured publisher feeds, the poll also reads those feeds through the existing
abstract cache. It accepts pictures from a matching DOI or JMIR's publisher article URL naming its DOI e-locator.
The same publisher-record match is available to exact entry backfills.
The poll registers these exact-record URLs in `entry_media_jobs.record_media`; the worker downloads only those images,
validates and deduplicates their bytes through `MediaStore`, and redelivers the existing entry. No image URL is inferred
from its title or borrowed from another record. Small supplied thumbnails keep their supplied resolution.
Ordinary news-page reads retrieve article text without extracting Open Graph, JSON-LD or body images. Original-page
image enrichment is off by default. An operator may enable `KNOWLEDGE_PLUGIN_MEDIA_PAGE_ENRICHMENT=true` to retain
declared previews and images inside one known CMS article body from that same text response, and to let `/text` queue
an exact entry whose images are missing. Site logos, QR codes, explicitly small icons and recommendations are excluded.
The flag does not disable images supplied by the same RSS/API record or WeChat's existing provider response.

Missing images are independent from cached text. The media worker processes record-supplied images normally; queued
original-page scans wait unless the page-enrichment flag is enabled. It makes no model or paid-provider calls.
The durable `entry_media_jobs` ledger has fenced leases, at most three attempts, bounded backoff, and terminal
`no-image`/`blocked` outcomes. Images are
merged into `Entry.media` and redelivered through the existing revision/seq path; text, facts and their timestamps stay intact.
It never scans the entire retained stream. The initial queue is empty, and the worker does nothing without a media directory.

For an existing published selection, provide its exact plugin entry IDs (one per line; at most 100). Inspect first or apply:

```bash
python -m knowledge_plugin media-backfill --from-records --entry-file /tmp/entry-ids.txt
python -m knowledge_plugin media-backfill --from-records --entry-file /tmp/entry-ids.txt --apply
```

Repeated `--entry <entry_id>` arguments also work. `--from-records` reads the source feed/API and matches each exact
entry identity; it does not scan article pages. The older page scanner requires the explicit `--original-pages` option.
Only targets with no stored media are recovered this way; older page-derived images are not relabelled as feed/API images.
The CLI handles only the specified list with four concurrent reads and a 120-second deadline per entry, sharing the
worker's daily cap. Interrupted leases expire and can be resumed by repeating
the command. Ordinary repetition skips completed/no-image/blocked checks; an explicit `--retry --apply` reopens only those
failed/no-image/blocked checks in the same bounded list, without overriding a live lease. HTTP challenges and robots refusals
are recorded, never bypassed. Research Square figures come only from that article's visible `figure` files in its public
page state, bound to its `rs-` identity; manuscript covers and unrelated figures are never substitutes.

## Daily medical subscription discovery

The existing crawler checks a bounded rotation of enabled medical publishers once per Shanghai calendar day. It reads explicit RSS/Atom links advertised by their own homepages, probes them through the normal protected fetch and robots policy, and validates nonempty feeds through the existing feed adapter. Only the already admitted HTTPS origin and medical category are inherited; mixed/general publishers, browser-only exits and owner-excluded institutions are not silently reclassified. Source discovery does not inherit an API robots exemption.

Validated feeds are stored under the existing `medical_sources_admitted` metadata key and enter the ordinary polling queue. Startup, file reload, AI source-request admission and medical discovery compose both dynamic channels together under one registry transaction lock. Parent removal/disable and current operator exclusions are checked again on composition. The source table owns the first successful fetch and entry count; a successful probe is not a published article.

`medical_source_discovery` retains the cursor, current lease and the last thirty measured runs: attempted publishers, validated candidates, admitted feeds, deferrals and zero-growth days. `newInstitutions` is zero by construction: this mechanism expands subscription coverage within trusted institutions, not the set of trusted institutions — new institutions are the automatic source discovery's (below), whose `parent-feed` line counts these admissions. It never invents a new-source quota or bypasses robots/challenges. The hourly discovery loop skips a day it has already completed; bounded interrupted attempts can resume on a later tick.

## Automatic source discovery and the source lifecycle

The target (owner, 2026-10-22) is at least ten net new working sources a day: admitted minus retired, where working
means the source produced a new entry during a seven-day trial. `discovery.py` runs hourly and does each step once a
Shanghai day:

1. **Retire** by rule (`lifecycle.py`), any source: two robots refusals in a row; 401/403 for seven days; nothing new for
   90 days; off-topic by the platform's own
   screen (more than half not medical and fewer than three medical entries in its window). A retired source is left
   out of the registry composition (`sources.retired_at`), keeps its row and history, and is re-checked (robots 30
   days, 401/403 7, silence 14; off-topic only by an operator).
2. **Decide trials** that ended: admitted with a new entry after the first poll and no more than half of what the
   platform screened judged not medical; with no verdict from the platform, admitted on its own fetch results when its
   medical basis is in data (a MEDLINE journal, a listed organisation, a request), else it waits up to seven more days.
3. **Gather** candidates by line — `outbound` (sites linked from recent entries' pages), `journal` (MEDLINE journals
   from the literature streams, then the NLM catalogue in rotation), `directory` (`registry/discovery.json`),
   `hot-origin` (the journals and sites of entries several publishers carried), `social` (quoted accounts, and the
   WeChat accounts our WeChat bodies credit as their origin — 「来源：…」, 「本文转载自…」, a closed marker list —,
   `social/wechat_discovery.py`: only a name two different accounts credit is proposed, and never a document or a database
   (「…共识」, 「…数据库」), a department word, the owner-excluded CDE or a general news account such as 新华社 or 人民日报),
   `request` (the source-request manifest, any lane but `ai`), `parent-feed`
   (`medical_discovery.py`), `readmit` (retired sources due for a re-check), `lead` (the sites, WeChat accounts and
   journals of the pages the platform's lead triggers handed over; see Leads below). A WeChat candidate of any line (also a
   lead's article link, `candidate_from_link`) is validated by one Dajiala call — `post_history` by its nickname (¥0.16)
   or by the link (¥0.14), at most 20 a Shanghai day across lines: Dajiala names exactly that account, its posts carry one
   `__biz` we do not read yet, and it posted within 30 days; it then goes on trial as an ordinary WeChat row (priority 4,
   one read a day). A lead's account is keyed `wechat:biz:<biz>` and validated by its link; candidates an earlier build
   keyed `wechat:<biz>` (asked for as a nickname: code 107) are moved to that key by each discovery run, once.
   An X candidate (`x:<handle>`, the author of a quoted post) is validated through SocialData
   (`social/x_discovery.py`): one user lookup and one page of its recent posts, at most 20 accounts a Shanghai day inside the
   day's SocialData spend cap (about US$0.004 each): the handle is a closed format, the account exists, is public, is not one
   we already read (by handle or by user id), and posted something of its own — not a retweet — within 30 days; it then goes on
   trial as an ordinary X row (`mode: signal`, an hourly read in a shared shard). Whether it is medical is the platform's screen.
   A candidate that waited only for the day's validations or a paused provider is due again the next day; one that waited for a
   key is due at once when the key is there.
4. **Validate** within each line's daily cap: reachable (direct), robots allows it, an existing adapter
   reads it, an item dated within 30 days, MEDLINE for a journal (and at least eight Crossref articles in 30 days). A
   valid candidate becomes an ordinary registry row on trial (`mixed` lane, every 6–24 hours; journals every 12–24).
   The journal line waits while Crossref's allowance is past 80 % used.

The plugin makes no content judgement: whether a source is medical is the platform's screen of what the source
delivered, reported back by the platform after each mirror (`POST /v1/sources/screening`). Counts by line and day are
in `discovery_daily` and `/v1/health` `discovery` (`today`, `history` of 14 days, `by_line`, `in_trial`).
`python -m knowledge_plugin lifecycle` prints what the rules would retire now (writes nothing; `--apply` retires);
`python -m knowledge_plugin discover [--lines a,b] [--caps line=n,…]` runs one cycle in the foreground.

## Pages that cannot be read, and the six platforms

- **Redirect shells.** A press release whose link is a page with no text of its own and one `<meta http-equiv="refresh">`
  (the 香港卫生防护中心's, 477 bytes) is followed once, through the same protected fetch, to a host the source's
  `allowed_hosts` names (`enrich/page.py`); the registry row names `info.gov.hk`. A second shell, or a target outside the hosts, is
  a note (`page_refresh_host_not_allowed`), not a request.
- **A page that answers 4xx** is asked three times — after an hour, after six hours — and is then final (`page_4xx_given_up`);
  a timeout, a 5xx and the host's pacing are still asked again hourly until the entry's 14-day horizon.
- **A source whose pages never read is `degraded`.** When at least 90 % of the last 20 page reads of a source's entries failed
  (and at least 10 were made) its health is `degraded` although its feed polls cleanly (`policy.text_failing`, from each poll and
  the hourly re-check); it clears itself when newer pages read. A page that failed but whose feed text stood in is neither.
- **A read the process does not come back from is not started again at once.** A polled source is leased for its read
  (`lease_owner`, `lease_until`), and so is a WeChat account (`social/collector.py` `_lease`); every way a read ends clears
  the lease. A lease still held when the process starts again is a read that killed it (the clean stop releases its own):
  the source is marked failed (`last_error_code` `worker_died`) and waits the failure backoff of `policy.failure_delay_s` —
  up to 30 minutes at the first death, doubling to six hours — instead of being read first after every restart
  (2026-10-27: one account's articles sent the plugin out of memory about once a minute for five hours, buying the same
  posts again at ¥0.26 a time).
- **Markup is taken out of a parsed page once.** `adapters/common.decompose_all` decomposes only the outermost of the nodes a
  `css()` lists; selectolax freed a node twice when an `<svg>` or `<noscript>` held another one, which left lexbor's tree
  looping (`Node.text()` appended about 35 MB a second) or empty (the text of the whole page gone). No code calls
  `decompose()` on a `css()` result any other way (`tests/test_markup_decompose.py`).
- **One failing platform never holds the other five of the six-platform monitor** (`social/crawl.py`): a crawl that fails
  records the attempt for that term and platform and parks the platform for three hours (doubled for every failure in a row, at
  most twelve), so the round robin goes on to the platforms it has not asked; a busy answer from GEO parks nobody, and a
  recovered platform comes back by itself. A platform that keeps failing reads `degraded`, then `unreadable`, as a source.

## Leads (contract 1.6.0)

The platform decides when to go looking for material — a daily watch, a congress in its window, a genre 精选 is short of, an
event that turned hot, a story without a Chinese report or without its primary source — searches through its own web-search
gateway, and posts what it found to `POST /v1/leads` (at most 50 addresses a call). Each address is answered on its own:
`accepted` (queued), `duplicate` (received before, or the stream holds it), `refused` (not a public address, an owner-excluded
host, or — reason `host_blocked` — a host whose lead reads robots.txt, a challenge page or a 401/403/451 refused within seven days
and no page of it was read since) or `capped` (`KNOWLEDGE_PLUGIN_LEADS_DAILY` a Shanghai day). `leads.py`'s loop then reads a few a minute under the plugin's
own rules — a page through the protected fetch (robots, pacing) with its main text and metadata, a WeChat article
bought through Dajiala within the shared daily cap (never read as a page), a DOI through Crossref, a PMID through PubMed's summary,
a trial number through ClinicalTrials.gov's API — and emits ordinary entries: a page or an article only when it carries a date
within 30 days. An entry goes under the registered source of its site, account or journal, else under a lead source of its own
(`evimed_knowledge.lead_sources`, access `lead`, never polled, owned by the site and named by what its page calls itself when that is a
name — never a copyright line, a host or a headline —, else by its outlet in a small host table, else by the title's last segment; a page's
title is its og:title or only h1 without the site it ends with), and the site, account or journal
becomes a discovery candidate of line `lead` unless `registry/discovery.json` excludes it. `/v1/health` `leads` counts today's
addresses by what came of them. The plugin still never calls the platform and makes no model call.

## Hot lists (contract 1.7.0)

The platform's hot-event trigger looks at what the public is reading — a war, an economic or policy decision, a public figure's
stated illness, a disaster — for the events that raise a general medical question. `hotlists.py`'s loop reads the configured public
boards every `KNOWLEDGE_PLUGIN_HOT_LISTS_INTERVAL_S` (1800 s): Baidu's realtime board (`top.baidu.com/api/board?platform=pc`, which
gives each entry a one-line description and a heat score), Toutiao's hot board and Weibo's hot search (`weibo.com/ajax/side/hotSearch`
with a Referer; the owner decided on 2026-10-25 to read it directly). English Wikipedia's most-viewed articles of the last day and
Google Trends' US trending searches are boards too, read only where `KNOWLEDGE_PLUGIN_HOT_LISTS_BOARDS` names them: mainland China
does not reach `wikimedia.org` or `trends.google.com`, and no exit of the Beijing deployment leaves it (the overseas relay they used
was retired on 2026-11-29). Each is read `direct`, as an API, through the protected fetch
(the host's pacing and budgets; robots.txt is not consulted), and its ranked entries — rank (pinned and sponsored entries left out),
title, heat, description and the board's link, never a post or an account — are kept 72 hours (`evimed_knowledge.hot_lists`) and
served at `GET /v1/hot-lists?since=<date-time>`, the oldest first, at most 300 snapshots an answer. A board that fails is
recorded (`/v1/health` `hot_lists`: each configured board's last good read and its last error) and the others go on. The plugin judges
nothing: which entries are events and whether one raises a medical question is the platform's model's call.

## The paper text chain (contract 1.5.1)

`/text` for a journal entry (`knowledge_plugin/enrich/`, rt-papers 2026-10-22): the indexes first — PubMed, Europe PMC,
Crossref, Elsevier's API (only with a key), Unpaywall, OpenAlex (`enrich/openalex.py`: an abstract rebuilt from its
inverted index, the PMC id, the open copy's licence) — then the publisher: the journal's own feeds (`config.abstract_feed`
on its registry row, read at most every two hours, `enrich/feeds.py`) and its landing page (`enrich/landing.py`: the DOI's
handle record names it, it is asked as `text/html` — doi.org answers the fetcher's JSON-first `Accept` with Crossref's
record — through the source's exit, then the browser; a challenge or a 403 is the answer, remembered per
host for a day, never got round). An open article's whole text comes from Europe PMC's `fullTextXML` (a PMC id) or from a
Creative-Commons page, as `body_text` with `## ` section titles and `text_kind` `full` (`enrich/jats.py`,
`enrich/article_html.py`); else its PDF stays `enrichment.oa_pdf_url`. A journal entry without text is asked again every
12 hours for 14 days; a feed's teaser or a page's standfirst answers at once and is replaced (the entry delivered again)
when an index gives the abstract.

**Top journals' research papers** (c3-primary, 2026-10-25; `text_policy.py`): an entry of a journal of authority 4 or 5 that
PubMed has not typed as an editorial, a letter, news and the like is asked for **21 days**, not 14, on a decaying schedule —
hourly for the first 12 hours, every 3 hours to the second day, every 8 hours to the end of the week, daily after — and
its PubMed and Europe PMC lookups are `priority="high"` requests, which may spend the fifth of those hosts' daily caps
(`HostRule.reserved`) every other request is refused; the text worker also claims these entries first. A PubMed record that
is final (`MEDLINE` / `PubMed-not-MEDLINE`) with no abstract ends the extension (note `pubmed_record_complete`). The hourly
maintenance reopens, once, the entries the 14-day rule gave up on that are still inside the 21 days
(`store.reopen_top_journal_texts`). A feed item counts as text when its last words are reference numbers ("…temporality.5,6")
or a closing heading in capitals (`feeds.without_tail`). A failed ask (a 5xx, a timeout, the plugin's own budget, a 200 that
could not be read) is repeated within the hour and is never an answer; another 4xx is the host's answer
(`Attempt.transient`). Measured on 2026-10-25 on 484 held top-journal items: PubMed gave an abstract for 8, Europe PMC 5,
Crossref none, OpenAlex 23 of 200 characters or more (a day after the plugin's first try, for NEJM's trials), the publisher
feeds 9.

`python tools/text_probe.py <doi-file>` runs the chain on DOIs (`doi` or `doi|source_id` a line) and prints which step
answered each, writing nothing; `python tools/measure_abstract_feeds.py` measures the configured feeds (text share, median
length, matchability). `python -m knowledge_plugin retext --kinds journal [--apply]` reads the journal entries the
platform asked for that have no text at all through the chain again. `retext --kinds unread-page [--apply]` (named
only) reads again the page entries the platform asked for that were answered `unavailable` with no text because the
page reader found no article (`page_no_main_text`) or met an error (`page_http-error`) — 643 News-Medical and 54
sciencenet pages in 30 days, from before the reader was replaced on 2026-10-22; a page that still fails stays as it
was, and a robots refusal, a challenge, a PDF or a journal entry is not among them.

## Social posts (contract 1.5.0)

X accounts (SocialData), WeChat official accounts (Dajiala) and six Chinese platforms (the GEO module's crawler) are
sources like any other — rows in `registry/social-sources.json`, entries in the same stream with a `seq`, a revision and
an identity key, polls in the fetch log, health by the same rule — but the scheduler's per-source loop never claims them:
`knowledge_plugin/social/` reads them, because their cost and pacing are not a source's.

- **X**: accounts packed two dozen to a search (`(from:a OR …) -filter:replies since_id:…`, ≤ 470 characters), each
  account's watermark moved only to its own newest post; editorial accounts every 30 minutes, the rest hourly; quoted
  posts and X Articles kept; photos and video posters re-encoded into the media store, read `direct` like every other image
  (`pbs.twimg.com` is not reached from Beijing: there the photos are `media_failures` and a post goes without them).
- **WeChat**: every account is re-resolved before its first read (a saved id is not trusted) — from an article verified
  to be its own, or, when the list has no such link (a Sogou temporary link is never kept) or the link answers a code
  that passes, by its nickname (`post_history`, ¥0.16, whose posts are then its first read) — and kept only when Dajiala
  names it as expected and, for a lookup by name, every post carries the account's `biz` from the list (anything else
  parks it for 30 days — and a change of that row reads it again at once, the park having been decided for the old row);
  then read by its original id at most twice a day,
  highest priority first; each new post's text bought once. A text that could not be bought with its post (a failure
  that passes, such as Dajiala's code 20002 while the balance runs low, or the cap) is bought when the platform asks
  `/text` for it — never read as a page: mp.weixin.qq.com refuses robots — at most six calls per entry with a doubling
  wait, and five failures in a row pause every body purchase for an hour. `python -m knowledge_plugin wechat-bodies
  [--days 7]` lists the WeChat entries answered `unavailable` without their text (writes nothing, calls nobody);
  `--apply` buys them within the day's cap and delivers each recovered entry again as its next revision.
- **Six platforms**: a standing watch list (`watch_list` in the same file, each term with its reason) searched one
  platform and one term at a time, 120 requests a day spread over the day, ten minutes' wait whenever GEO's crawler is
  busy. A post keeps the platform's counts, a 300-character excerpt (its `summary`), **its own text whole** (`/text`
  `body_text`, whitespace normalised, at most 20,000 characters, the title not repeated in it; a post that says nothing
  beyond its title has none) and, on XHS and Weibo, its **pictures**, in order, at most eight — never its author. The crawl
  asks those two for the provider's raw answer and reads only the pictures' file ids out of it, because the crawler redacts
  every address (`social/crawl.py`, `pictures_of`); Douyin, Bilibili and Channels give no such id. The raw answer is dropped there, and the pictures go through
  the media store like an X post's. A post stored before 2026-10-31 (an excerpt, no picture) is filled when a later
  read of the crawl answers it whole, and delivered again as its next revision. `python -m knowledge_plugin
  social-bodies [--apply]` does the same for the posts the crawl will not see again, from the crawler's retained jobs
  (no crawl, no request against the day's cap): the dry run prints one line per platform; `--apply` stores the whole
  texts and delivers the entries again; run twice, the second finds nothing.
- **Money**: every paid call is a row of `provider_calls`; a provider's daily cap stops that provider until the next
  Shanghai day and nothing else; `/v1/health`'s `providers` names calls, spend, cap, balance and the last error.

The lists are built from dated research files: `tools/verify_x_accounts.py --key-file <path>` checks each X candidate
once (exists, public, posted in the last 90 days; status lines only, never the key) and `tools/build_social_registry.py`
writes `registry/social-sources.json` (`--check` verifies the committed file).

## Add or change a source

The registry is data, not code. `registry/sources.json` is generated from the probe registry
(`registry/probe-sources.json`) plus the hand-kept `registry/overrides.json`:

1. Edit `registry/overrides.json` (keyed by source id; fields win over derived values, `config`
   merges key by key; `_why` keys are comments) — e.g. selectors for a list page, a cadence, an
   `authority`, `enabled: false`. A source that is not in the probe registry (the EviMed API scans)
   is a whole row in `registry/extra-sources.json`. Explicit `owner_excluded` rows stay disabled even when an older operator enable exists; CDE and all Fierce rows are excluded. Which rows are on is a rule in the build
   (P0 on every exit this build has; P1 list pages with selectors; the EviMed scans), and an adapter that rejects a
   row's configuration keeps it off with the reason. A probe-registry row whose `egress` is `relay` (the 2026-09 probes
   read it only from abroad) loads on `direct` and off, `probe_beijing_unreachable`, unless an override names the exit a
   Beijing probe read it through: the re-probe of 2026-11-29, when the overseas relay was retired, is in the overrides'
   `_why_exit_20261129` / `_why_disabled_20261129` (20 read directly, Google's health blog through the browser, the rest off as
   `probe_beijing_refused` or `probe_beijing_unreachable`). An exit outside this build's vocabulary fails the build.
2. `python tools/build_registry.py` rewrites `registry/sources.json` (deterministic; `--check`
   verifies the committed file). URLs are templates: `{since:%Y-%m-%d}`, `{today:%Y%m%d}`,
   `{issn}`, `{cursor}` — a literal date in a URL fails the build.
3. `python -m knowledge_plugin check-registry` and `pytest tests/test_registry_load.py`.
   A running plugin picks the new file up within a minute (rows missing from the file are
   retired, never deleted; an operator's `operator_enabled` survives reloads).

HTML lists may declare up to three `config.selector_fallbacks`, each a vetted CSS mapping with
`item`, `title`, `link` and `date`. On a permitted page with no primary entries, the adapter tries
these bounded candidates and accepts only dated normalized entries with allowed links. The
primary selector is never overwritten; successful recovery is recorded as
`html_list_recovered_selector=N`. This is deterministic recovery from captured page structures,
not a model proposer, a login/challenge bypass or permission to enable an excluded source. The
2026-09-29 source expansion and deferred reasons are recorded in
`registry/research/source-expansion-2026-09-29.json`; raw protected responses and their hashes live
in `tests/fixtures/source-expansion-20260929/probe-captures.json`.

The complete omitted-source sweep is recorded in `registry/research/source-expansion-2026-09-30.json`:
each previously unprobed P1 source has a protected response or refusal and an explicit disposition.
Conference pages and inline changelogs may be monitored as one canonical document with meaningful
body text; meeting dates remain context, never fabricated publication timestamps. CSS, scripts,
templates and other nonvisible markup are excluded from extracted text.

c5-sources (2026-10-26) added 71 verified rows (21 provincial drug regulators, 17 European national medicine regulators, 23
university and medical-school newsrooms, 10 deals-and-financing media; the Danish Medicines Agency and pharmaphorum feeds were read
and left out because production's discovery already polls them), recorded in
`registry/research/source-expansion-2026-10-26.json` and each switched on by an `overrides.json` `enabled` that says why; the same
change retired `36kr-medical` (its channel answers 404: the probe row is `egress: none`, so the build no longer loads it and the
plugin retires the stored row) and left `hopkins-medicine-newsroom` and `mayo-clinic-news` off as `probe_cloudflare`. Three
readings in the html-list adapter came with it: a list marker in front of the link text (`· `) is not part of the title; a title
the page cut with `…` or `...` is read whole from the `title` attribute of the node, its link or its item when that attribute
continues the visible text; and a date written with a Chinese month name (`十月 15, 2026`) is a date. Every row of the batch is
`egress: direct`, which for the foreign sites is an assumption until `python -m knowledge_plugin.probe --egress direct --source <id>`
has been run from the Beijing host; one that cannot be reached there on the direct or the browser exit is switched off
by an override, with the reason.

FDA tables without detail URLs can set `link_to_source_page: true`, an actual `selectors.id`, and
an `identity_prefix` such as `fda:novel-approvals`. This mode is restricted to FDA regulator pages.
The real page URL remains the link, while a canonical-page/row digest uses the existing FDA event
identity contract, preserving separate records through platform deduplication. The FDA calendar's
public JSON reader uses its source-modification timestamp and keeps meeting times in the summary.
OpenAlex work queries specify both date bounds and article/review types. Publisher-linked
QuoteMedia ticker streams are media sources; distributors and truncated excerpts stay explicit.

## Tests

`pytest` (from this directory, with the dev requirements). Database tests use a scratch database
on `KNOWLEDGE_PLUGIN_TEST_DATABASE_URL` (default `postgresql://postgres@127.0.0.1:55433`) and are
skipped when no server answers. Adapters are tested against recorded real responses in
`tests/fixtures/` (`tests/adapters/`, `tests/enrich/`).

The asynchronous social collector reads its Bearer key for every HTTP request. In Compose, set
`KNOWLEDGE_PLUGIN_SOCIAL_CRAWL_KEY_HOST_FILE` to a separate copy readable by UID 10002 (for example,
owned by 10002 with mode 0600). The control plane's `OPEN_SCIENCE_GEO_SOCIAL_API_KEY_HOST_FILE`
remains owner-only for its own process; do not weaken that file's permissions to share it across users.
Both services use the same provider credential, but mount independently owned files. Set
`KNOWLEDGE_PLUGIN_SOCIAL_CRAWL_ALLOW_PLAINTEXT=true` only when intentionally using the approved HTTP
collector endpoint. A submitted job is polled under its original deadline; a poll failure never re-POSTs it.
