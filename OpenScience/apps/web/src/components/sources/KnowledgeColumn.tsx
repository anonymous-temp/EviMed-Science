import { EmptyState } from "@/components/cards/EmptyState";
import { FilesSkeleton } from "@/components/cards/Skeletons";
import { Link } from "react-router";
import { cn } from "@/lib/cn";
import { listPath, stateForView, type KnowledgeListState, type KnowledgeView } from "@/lib/knowledgeNav";
import { buttonClasses } from "@/components/ui/Button";
import { List, ListRow } from "@/components/ui/ListRow";
import type { ProjectChoice, ProjectGroups } from "./useProjectGroups";

const VIEWS: ReadonlyArray<{ value: KnowledgeView; label: string }> = [
  { value: "documents", label: "资料" },
  { value: "collections", label: "收藏" },
  { value: "pages", label: "知识页" },
  { value: "graph", label: "图谱" },
  { value: "outputs", label: "对话产出" },
];

/** Shared destinations for every knowledge-base view. */
export function knowledgeViewItems(view: KnowledgeView, pagesOffered: boolean, collectionsOffered: boolean) {
  const compiled = pagesOffered || view === "pages" || view === "graph";
  return VIEWS.filter(entry => (entry.value !== "collections" || collectionsOffered)
    && (compiled || (entry.value !== "pages" && entry.value !== "graph")));
}

/**
 * Component: KnowledgeViews; owner: H; rules: DS21, DS22.
 * Anatomy: Addressed knowledge destinations in the common header or above a narrow list.
 * Variants: Account documents/collections and project pages/graph/outputs; feature-owned offers.
 * States: Current destination is marked; unavailable destinations are omitted.
 * Hit area: Shared small text-button links; the whole label navigates.
 * Keyboard: Native links retain browser history, focus and open-in-new-tab support.
 * Long content: Complete labels wrap within the column rather than clipping.
 * Theme: Existing text, current-state and focus tokens.
 * Responsive: Compact links fit the master column and wrap on narrow surfaces.
 * Verification: SourcesPage and collection navigation tests; narrow-view browser checks.
 */
export function KnowledgeViews({ view, state, pagesOffered, collectionsOffered = false }: {
  view: KnowledgeView; state: KnowledgeListState; pagesOffered: boolean; collectionsOffered?: boolean;
}) {
  const shown = knowledgeViewItems(view, pagesOffered, collectionsOffered);
  return (
    <nav aria-label="知识库的内容" data-knowledge-views="" className="flex shrink-0 flex-wrap items-center gap-1">
      {shown.map((entry) => (
        <Link
          key={entry.value}
          to={listPath(stateForView(state, entry.value))}
          aria-current={entry.value === view ? "page" : undefined}
          className={buttonClasses({ variant: "text", size: "sm", className: cn("px-2 first:pl-0", entry.value === view ? "text-text underline underline-offset-4 hover:text-text" : "") })}
        >
          {entry.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The projects, as the column of the three project views: a project is chosen, and the pane shows its pages, graph or delivered files. The
 * ones the person works in come first, then the studies and the 循证 GEO projects, each under its own heading when there is more than one
 * kind. A row is a link to the same view of that project, so the choice is in the address. The current project stays reachable while the
 * groups load, and an empty read says so rather than leaving a blank column.
 */
export function ProjectList({ groups, chosen, hrefFor, current = null, loading = false }: {
  groups: ProjectGroups;
  chosen: string | null;
  hrefFor: (projectId: string) => string;
  current?: ProjectChoice | null;
  loading?: boolean;
}) {
  const kinds = [
    { heading: "我的项目", choices: groups.own },
    { heading: "虚拟临床研究", choices: groups.studies },
    { heading: "循证 GEO", choices: groups.communication },
  ].filter((kind) => kind.choices.length > 0);
  const row = (choice: ProjectChoice) => (
    <ListRow key={choice.id} to={hrefFor(choice.id)} selected={choice.id === chosen} title={<span className="block truncate">{choice.label}</span>} />
  );
  return (
    <div data-project-list="">
      {loading && <FilesSkeleton />}
      {kinds.length > 0 ? kinds.map((kind) => (
        <section key={kind.heading} aria-label={kind.heading}>
          {kinds.length > 1 && <h2 className="px-2 pb-1 pt-3 text-caption text-text-3">{kind.heading}</h2>}
          <List label={kind.heading}>{kind.choices.map(row)}</List>
        </section>
      )) : current ? (
        <List label="我的项目">{[current].map(row)}</List>
      ) : !loading && <EmptyState title="暂时没有可显示的项目" reason="项目读取后，会在这里列出。" />}
    </div>
  );
}
