import { Navigate, useLocation, useParams } from "react-router";
import { safeAppReturnPath } from "@evimed/domain";

/**
 * Component: EvimedCollectionsRedirect; owner: H; rules: DS21.6, DS22.
 * Anatomy: Compatibility route for bookmarked collection lists and readers.
 * Variants: Literature, guideline and drug-label addresses.
 * States: Replaces the old address without rendering a second page.
 * Hit area: None; navigation is the route's only effect.
 * Keyboard: Browser back does not stop on the obsolete address.
 * Long content: Opaque detail references are query-encoded without interpretation.
 * Theme: No rendered surface.
 * Responsive: Identical address behavior at every width.
 * Verification: Router and collection tests cover categories, page/detail, safe origins and history replacement.
 */
export function EvimedCollectionsRedirect() {
  const { category } = useParams<{ category?: string }>();
  const location = useLocation();
  const previous = new URLSearchParams(location.search);
  const next = new URLSearchParams({ view: "collections", category: category === "guidelines" || category === "drugs" ? category : "literature" });
  for (const key of ["page", "detail"]) {
    const value = previous.get(key);
    if (value) next.set(key, value);
  }
  const state: unknown = location.state;
  const returnTo = safeAppReturnPath(typeof state === "object" && state !== null ? (state as { returnTo?: unknown }).returnTo : null);
  return <Navigate to={`/app/files?${next}`} replace state={returnTo ? { returnTo } : null} />;
}
