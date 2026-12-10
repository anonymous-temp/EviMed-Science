import { BookOpen, ClipboardList, FlaskConical, Pill } from "lucide-react";
import { Link, useLocation } from "react-router";
import { type ModuleDirectoryRow } from "@/components/sidebar/ModuleDirectoryNav";
import { EVIMED_SEARCH_CATEGORIES, evimedSearchCategory, type EvimedSearchCategory } from "@/lib/evimedSearchClient";

const ICONS: Record<EvimedSearchCategory, typeof BookOpen> = { literature: BookOpen, guidelines: ClipboardList, drugs: Pill, trials: FlaskConical };

/**
 * The four categories of 医学检索 at `/app/search/<category>`. Switching keeps the keyword of a search that is on screen (`?q=`), as the
 * page's own switch did; filters, page and an open detail belong to the category they were made in and are not carried (the page brings back what a
 * category was left at). The open category's own row returns to its list as it is, filters and page kept, leaving an open detail.
 */
export function searchDirectoryRows(pathname: string, search: string): ModuleDirectoryRow[] {
  const active = evimedSearchCategory(/^\/app\/search\/([^/]+)/.exec(pathname)?.[1]);
  const q = new URLSearchParams(search).get("q")?.trim();
  const suffix = q ? `?${new URLSearchParams({ q })}` : "";
  const own = new URLSearchParams(search); own.delete("detail");
  const ownSuffix = own.size ? `?${own}` : "";
  return EVIMED_SEARCH_CATEGORIES.map(category => ({ key: category.value, label: category.label, icon: ICONS[category.value], to: `/app/search/${category.value}${category.value === active ? ownSuffix : suffix}`, current: category.value === active }));
}

/** Category navigation within the results page. Verification: SearchWorkspaceNav.test.tsx. */
export function SearchWorkspaceNav() {
  const location = useLocation();
  return <nav aria-label="医学检索类别" className="mb-4 overflow-x-auto">
    <div data-search-category-nav="" className="inline-flex min-w-max items-center gap-1 rounded-full p-1">
      {searchDirectoryRows(location.pathname, location.search).map(row => {
        const Icon = row.icon;
        return <Link key={row.key} to={row.to} aria-current={row.current ? "page" : undefined}
          className={`inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-ui transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${row.current ? "font-semibold text-accent" : "text-text-2 hover:bg-surface-2 hover:text-text"}`}>
          <Icon size={16} aria-hidden="true" />{row.label}
        </Link>;
      })}
    </div>
  </nav>;
}
