# Archive paper cards

Offline lab stage 1. The extractor reads a frozen open-access JATS archive and produces evidence-linked cards for later review. It has no production imports. The existing paper-gold transfer index continues to serve the separately curated, frozen readings.

## Run from OpenScience

```bash
python3 -B evals/research-knowledge/extract.py --archive ARCHIVE --out DRY_OUT \
  --dry-run --sample stratified --limit 200
python3 -B evals/research-knowledge/report.py --out DRY_OUT
python3 -B -m pytest -p no:cacheprovider evals/research-knowledge
```

The archive contains `archive.db` and `bodies/PMC*.xml.zst`. Python uses the installed `zstandard` module or the `zstd` binary. Output goes in a separate directory. Sampling rotates journals and years deterministically and excludes current documents listed in `holds`. Dry-run calls the fake client and projects spend with estimated input, 4,096 output tokens per article and zero cache hits. The input estimate is one token per four UTF-8 bytes plus chat framing. Dry-run cards are marked simulated.

An authorized paid run uses a fresh output directory, omits `--dry-run`, and requires `--max-cny` and `DEEPSEEK_API_KEY` in the environment. Clear the actual outbound text for personal details and confirm the campaign budget before starting. The text builder omits author metadata and acknowledgements. Names and personal details can still occur in titles, body text, tables and captions. The default endpoint and model match OpenScience's gateway and config (`https://api.deepseek.com`, `deepseek-flash`). The client uses HTTPS with redirects disabled. A call has a 120-second wall-clock deadline and up to three attempts on transient failures. `--price-in`, `--price-out`, and `--price-cache-hit` are CNY per million tokens. `--price-multiplier` scales all three.

## Outputs and evidence

- `cards.jsonl` stores source identity, SHA-256 of the verified XML, licence, truncation and cut section IDs, and the card or failure reason. The card contains design, topics, question, units, methods, findings, limitations, open problems, pitfalls, and tool suggestions. A card is `empty` when no quote-backed item survives.
- Quotes are checked against contiguous text retained in the prompt after NFKC, whitespace, quote and dash normalization. `quote_start` and `quote_end` are character offsets into `article.build_article(xml).full_text`. Each finding number must appear literally in its quote. Drop counts preserve valid neighbors. Design, topics and tool suggestions get shape checks. Item interpretations, counts in `units.n`, section labels supplied by the model, publication notices and transferability still need review.
- `ledger.jsonl` records each attempt and its provider token counts when available. `cost_cny` is the observed charge estimate from those counts. `charged_cny` is the amount counted toward the cap and includes the full reservation when usage is unknown. Dry-run attempts cost zero. `STATUS` records start, every 250 completed articles, and the stop reason. The report uses the latest card per PMCID and all ledger attempts.
- Before dispatch the batch reserves one estimated token per prompt UTF-8 byte plus framing and the maximum completion. The cap is cumulative for the output directory. The reservation assumes the endpoint respects the completion limit, prompt bound and supplied prices. An observed overrun stops dispatch with `usage_exceeded_reservation`.
- A repeat run in the same directory skips completed or empty cards and retries failures. Use the same frozen archive, model and endpoint. SIGINT or SIGTERM stops dispatch and drains outstanding calls within their deadlines. After a crash the runner removes torn trailing records and conservatively charges interrupted reservations. If a call completed before its card was durable, resuming may call the article again. An exclusive directory lock keeps concurrent writers from sharing an output directory.
