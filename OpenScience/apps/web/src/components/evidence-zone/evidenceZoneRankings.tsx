export const EVIDENCE_ZONE_RANKINGS = [
  { value: "recommend", label: "推荐" },
  { value: "active", label: "活跃榜", series: 2, tagClass: "bg-[color:color-mix(in_srgb,var(--series-2)_20%,var(--surface))]" },
  { value: "like", label: "高赞榜", series: 5, tagClass: "bg-[color:color-mix(in_srgb,var(--series-5)_20%,var(--surface))]" },
  { value: "comment", label: "热议榜", series: 1, tagClass: "bg-[color:color-mix(in_srgb,var(--series-1)_20%,var(--surface))]" },
  { value: "score", label: "同评高分", series: 4, tagClass: "bg-[color:color-mix(in_srgb,var(--series-4)_20%,var(--surface))]" },
].map(option => ({ ...option, marker: option.series
  ? <span data-zone-ranking={option.value} className="h-2 w-2 rounded-full" style={{ backgroundColor: `var(--series-${option.series})` }} /> : undefined }));
