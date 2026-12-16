# Query terms and several endpoints

## Term normalization

Before the first count, normalize the medicine with `mcp__evimed__drug_term_normalize` and map each requested event to the MedDRA preferred terms it will be counted under. Spontaneous reports code reactions as preferred terms, so a lay phrase, a lower-level term or a misspelt name matches no report, and the resulting zero says nothing about the event. Record in the report each input term, what it normalized or mapped to and which vocabulary did it; name a term that did not normalize as unmatched. Normalization states what the query terms denote: compare it with the job's drug coverage, and pass synonyms as aliases only when the person or protocol declares aliases.

## Several endpoints

When the question names several events, send all their preferred terms to one job. One report often lists several of these events, and only a job that counts them over one report set returns the overlap between terms; separate jobs each count their own report set and cannot show how far those sets coincide. Report each term's row, the overlap counts the job returns and, from those counts, which events the report set can and cannot separate. The pooled row of such a job counts reports with any of the listed terms: a report-level union, not an endpoint of its own unless the question defines one. When separate jobs were already run, say that co-reporting was not counted, and assume neither overlap nor independence.

## Label conditions

Compare each reported action with the full passage and its cross-references. A quote match establishes wording only. An indexed snapshot alone cannot establish current instructions. Trace the conditions again after editing, and distinguish past case management from label directions.
