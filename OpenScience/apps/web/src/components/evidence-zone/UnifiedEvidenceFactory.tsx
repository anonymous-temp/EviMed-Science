import { useSearchParams } from "react-router";
import { PageShell } from "@/components/layout/PageShell";
import type { ToolbarProps } from "@/components/ui/Toolbar";
import { EvidenceFactory } from "./EvidenceFactory";
import { FrontierColumns, FrontierNavigation } from "@/components/frontier/FrontierSidebar";

/**
 * Anatomy: top frontier destinations and the account review controls/queue.
 * Variants: all pending cards or a source-topic scope addressed by the URL.
 * States: the factory keeps permission, loading, empty and failed reads distinct.
 * Hit area: existing navigation and factory controls.
 * Keyboard: native navigation links, toolbar and addressed reader controls.
 * Long content: the review list and card reader own their reading measures.
 * Theme: existing page and control tokens.
 * Responsive: destination links remain above the queue and scroll horizontally on phones.
 * Verification: factory integration tests cover addressed records and scope changes.
 */
export function UnifiedEvidenceFactory({ toolbar }: { toolbar: ToolbarProps }) {
  const [params, setParams] = useSearchParams();
  return <EvidenceFactory topicId={params.get("factoryTopic") || undefined} reviewId={params.get("factoryReview") ?? ""}
    onReviewChange={id => setParams(current => {
      const next = new URLSearchParams(current);
      if (id) next.set("factoryReview", id); else next.delete("factoryReview");
      return next;
    }, { replace: true })}
    render={slots => <PageShell title="前沿动态" documentTitle="证据工厂" toolbar={{
      ...slots.toolbar, label: "证据工厂筛选与搜索",
    }}><FrontierColumns navigation={<FrontierNavigation toolbar={toolbar} />}>{slots.children}</FrontierColumns></PageShell>} />;
}
