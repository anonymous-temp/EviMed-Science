import { Fragment } from "react";
import { highlightParts } from "@/components/sources/sourceView";

/**
 * Component: Highlighted; rules: DESIGN.md "Search results mark the match".
 * Anatomy: the text, with each word of the query that occurs in it marked.
 * Variants: none — the knowledge base's own marking (`highlightParts`, `bg-highlight`) on every search result list.
 * States: no query or no match renders the text unchanged.
 * Hit area: none (inline text).
 * Keyboard: none.
 * Long content: inline; the parent wraps or clamps.
 * Theme: the shared highlight token.
 * Responsive: inline.
 * Verification: Highlighted.test.tsx; the medical-search and conversation-search lists use it.
 */
export function Highlighted({ text, query }: { text: string; query?: string | null }) {
  const parts = highlightParts(text, query ?? "");
  // The unmarked text stays text: an element around each piece would change nothing on screen, and a link or button whose name
  // is computed from its content would be read with the pieces apart.
  return <>{parts.map((part, index) => (part.match ? <mark key={index} className="bg-highlight text-text">{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>))}</>;
}
