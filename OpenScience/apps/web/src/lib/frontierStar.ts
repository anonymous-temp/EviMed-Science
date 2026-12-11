import { frontierErrorMessage, starFrontierItem, unstarFrontierItem, type FrontierItem, type FrontierItemState } from "./frontierClient";
import { toast } from "./toast";
import { performWrite, unknownOutcomeMessage, type WriteOutcome } from "./writeOutcome";

/**
 * Star or unstar a frontier item, the same on every surface that offers it (the feed, a zone's items, a linked item, a zone's
 * source workbench): the star fills at once (`WRITE_GRADES["frontier.star"]`), a refusal empties it again with the reason, an
 * answer that never came keeps it and says the result is not yet known. `show` patches the surface's own copy of the item's state;
 * the server's answer, when it comes, is the state shown.
 */
export async function toggleFrontierStar(item: Pick<FrontierItem, "id" | "state">, show: (state: Partial<FrontierItemState>) => void): Promise<WriteOutcome<FrontierItemState>> {
  const next = !item.state.starred;
  const outcome = await performWrite("frontier.star", {
    write: () => (next ? starFrontierItem(item.id) : unstarFrontierItem(item.id)),
    apply: () => show({ starred: next }),
    rollback: () => show({ starred: !next }),
  });
  if (outcome.kind === "succeeded") show(outcome.value);
  else if (outcome.kind === "unknown") toast.error(unknownOutcomeMessage(next ? "收藏" : "取消收藏"));
  else toast.error(frontierErrorMessage(outcome.error));
  return outcome;
}
