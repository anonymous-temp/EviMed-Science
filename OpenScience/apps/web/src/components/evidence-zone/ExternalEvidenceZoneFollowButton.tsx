import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Tag } from "@/components/ui/Tag";
import { evidenceZoneRequest, type EvidenceZone } from "@/lib/evimedEvidenceZoneClient";
import { sessionGeneration } from "@/lib/sessionLifecycle";
import { webErrorMessage } from "@/lib/apiClient";
import { toast } from "@/lib/toast";
import { invalidateEvidenceZoneData } from "./useEvidenceZoneData";
import { SOURCE_ZONE_CACHE, SOURCE_ZONE_DIRECTORY_PREFIX } from "./evidenceZoneCacheKeys";

/**
 * Anatomy: provider follow action or ownership label.
 * Variants: followed, unfollowed and owned.
 * States: guarded pending request, optional authoritative refresh lock and session-scoped feedback.
 * Hit area: shared small Button.
 * Keyboard: native button activation.
 * Long content: the full zone name is retained in the accessible label.
 * Theme: shared action and tag roles.
 * Responsive: intrinsic control width.
 * Verification: EvidenceZonePage.test.tsx exercises duplicate activation and upstream state refresh.
 */
export function ExternalEvidenceZoneFollowButton({ zone, refreshing = false, disabled = false }: { zone: EvidenceZone; refreshing?: boolean; disabled?: boolean }) {
  const [pending, setPending] = useState(false), lock = useRef(false);
  if (zone.mine) return <Tag>我创建的</Tag>;
  const follow = async () => {
    if (lock.current || refreshing || disabled) return;
    lock.current = true; setPending(true);
    const generation = sessionGeneration();
    try {
      await evidenceZoneRequest(zone.followed ? "unfollow" : "follow", { id: zone.id });
      if (generation !== sessionGeneration()) return;
      invalidateEvidenceZoneData(SOURCE_ZONE_CACHE, SOURCE_ZONE_DIRECTORY_PREFIX);
      invalidateEvidenceZoneData(SOURCE_ZONE_CACHE, `info:${zone.id}:`);
      toast.success(zone.followed ? "已取消关注" : "已关注专区", { sessionGeneration: generation });
    }
    catch (error) { toast.error(webErrorMessage(error, { fallback: "关注状态未能更新，请刷新后重试。" }), { sessionGeneration: generation }); }
    finally { lock.current = false; if (generation === sessionGeneration()) setPending(false); }
  };
  return <Button variant="secondary" size="sm" loading={pending || refreshing} disabled={disabled || refreshing} onClick={() => void follow()} aria-label={`${zone.followed ? "取消关注" : "关注"}${zone.title}`}>{zone.followed ? "已关注" : "关注"}</Button>;
}
