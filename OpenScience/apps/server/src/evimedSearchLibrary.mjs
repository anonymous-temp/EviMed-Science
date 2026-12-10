import { createHash } from "node:crypto";

/** Keep imported service text literal in a Markdown note, including clinical comparisons. @param {unknown} value */
const literal = value => String(value ?? "").replace(/\\/g, "\\\\").replace(/([`*_[\]<>#!])/g, "\\$1");

/** A source address is optional; a redacted or credential-bearing address is never filed as provenance. @param {unknown} value */
function sourceAddress(value) {
  if (typeof value !== "string" || value.includes("[redacted]")) return null;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password
      || [...url.searchParams.keys()].some(key => /token|secret|credential|authorization|api.?key|signature/i.test(key))) return null;
    return url.href;
  } catch { return null; }
}

/**
 * A stable note of the record's currently readable text, never a claim to PDF bytes or paid full text.
 * Its key names the trusted provider record; its bytes contain neither session references nor a fetch timestamp.
 * @param {string} category @param {Record<string,string>} parameters @param {any} detail
 */
export function evimedSearchLibraryNote(category, parameters, detail) {
  const identity = category === "drugs" ? [parameters.source, parameters.pdfName] : [parameters.id || parameters.name];
  const stableKey = `evimed-search:${category}:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
  const heading = String(detail.title || { literature: "Literature record", guidelines: "Guideline record", drugs: "Drug-label record" }[category]);
  const url = sourceAddress(detail.url);
  const body = [
    "This snapshot contains only the currently readable abstract or sections and may not include the complete original.",
    "", `Original title: ${literal(heading)}`, `Record category: ${{ literature: "Literature", guidelines: "Guideline", drugs: "Drug label" }[category]}`,
    ...(detail.source ? [`Source: ${literal(detail.source)}`] : []),
    ...(detail.doi ? [`DOI: ${literal(detail.doi)}`] : []),
    ...(url ? [`Source URL: ${literal(url)}`] : []),
    ...detail.metadata.flatMap(row => row.value ? [`${literal(row.label)}: ${literal(row.value)}`] : []),
    "",
    ...detail.sections.flatMap(section => section.text.trim() ? [`## ${literal(section.title)}`, "", literal(section.text), ""] : []),
    ...(!detail.sections.some(section => section.text.trim()) ? ["No readable body was available; this snapshot contains bibliographic information only.", ""] : []),
  ].join("\n");
  return { stableKey, title: heading.replace(/\s+/g, " ").trim().slice(0, 2000), body };
}
