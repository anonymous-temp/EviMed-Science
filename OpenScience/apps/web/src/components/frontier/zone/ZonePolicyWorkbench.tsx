import { useEffect, useMemo, useState } from "react";
import { Building2, ExternalLink, Star } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MenuSelect } from "@/components/ui/MenuSelect";
import { Section } from "@/components/ui/Section";
import { Tag } from "@/components/ui/Tag";
import { safeWebHref } from "@/lib/readPages";
import {
  AGENCY_CATEGORY_COUNTS,
  OFFICIAL_POLICY_AGENCIES,
  type AgencyCategory,
  type AgencyLevel,
} from "./policyAgenciesData";
import { ZoneSourceWorkbench } from "./ZoneSourceWorkbench";

type PolicyWorkbenchProps = { zoneId: string; from: { to: string; label: string }; active?: boolean };
const policyRole = "policy";

function loadStars(zoneId: string): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(`evimed:policy-stars:${zoneId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * ⑧ 政策情报台:
 * - Official agency directory navigation (11 categories, 576-agency taxonomy overview + direct official links)
 * - Category / level / starred focus filters with local persistence
 * - Global dual-hit search across official agencies + current zone's curated policy stream
 */
export function ZonePolicyWorkbench({ zoneId, from, active = true }: PolicyWorkbenchProps) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<AgencyCategory | "all">("all");
  const [level, setLevel] = useState<AgencyLevel | "all">("all");
  const [onlyStarred, setOnlyStarred] = useState(false);
  const [stars, setStars] = useState<ReadonlySet<string>>(() => loadStars(zoneId));

  useEffect(() => {
    setStars(loadStars(zoneId));
  }, [zoneId]);

  const toggleStar = (id: string) => {
    setStars((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        window.localStorage.setItem(`evimed:policy-stars:${zoneId}`, JSON.stringify([...next]));
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  };

  const matchedAgencies = useMemo(() => {
    const term = search.normalize("NFKC").trim().toLowerCase();
    return OFFICIAL_POLICY_AGENCIES.filter((agency) => {
      if (category !== "all" && agency.category !== category) return false;
      if (level !== "all" && agency.level !== level) return false;
      if (onlyStarred && !stars.has(agency.id)) return false;
      if (!term) return true;
      return `${agency.name} ${agency.category} ${agency.region} ${agency.focus}`.toLowerCase().includes(term);
    });
  }, [search, category, level, onlyStarred, stars]);

  const totalCatalogCount = useMemo(
    () => AGENCY_CATEGORY_COUNTS.reduce((sum, item) => sum + item.totalInDirectory, 0),
    [],
  );

  return (
    <div className="space-y-6" hidden={!active}>
      {active && (
        <Card className="zone-core-surface-card space-y-4">
          <Section
            level="sub"
            title={`官方机构导航（11 类 · 体系收录 ${totalCatalogCount} 家）`}
            count={matchedAgencies.length}
          >
            {/* 11-Category Quick Ribbon */}
            <div role="group" aria-label="官方机构分类" className="mb-3 flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-pressed={category === "all"}
                onClick={() => setCategory("all")}
                className={`rounded-full border px-2.5 py-1 text-caption transition-colors focus-visible:outline-focus ${
                  category === "all" ? "border-accent bg-accent-soft text-white" : "border-border bg-surface-2 text-text-2 hover:text-white"
                }`}
              >
                全部 11 类
              </button>
              {AGENCY_CATEGORY_COUNTS.map((item) => {
                const pressed = category === item.category;
                return (
                  <button
                    key={item.category}
                    type="button"
                    aria-pressed={pressed}
                    onClick={() => setCategory(pressed ? "all" : item.category)}
                    className={`rounded-full border px-2.5 py-1 text-caption transition-colors focus-visible:outline-focus ${
                      pressed ? "border-accent bg-accent-soft text-white" : "border-border bg-surface-2 text-text-2 hover:text-white"
                    }`}
                  >
                    {item.category} <span className="font-mono text-text-3">{item.totalInDirectory}</span>
                  </button>
                );
              })}
            </div>

            {/* Dual-Hit Search & Level / Starred Filters */}
            <div className="grid items-end gap-3 [@container(min-width:44rem)]:grid-cols-[minmax(0,1.4fr)_minmax(0,0.7fr)_auto]">
              <Input
                label="全局搜索（机构 + 政策双命中）"
                placeholder="输入机构名、地区或政策主题（如：医保局、集采、双通道）"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <MenuSelect<AgencyLevel | "all">
                label="机构层级"
                value={level}
                options={[
                  { value: "all", label: "全部层级" },
                  { value: "国家级", label: "国家级" },
                  { value: "省级", label: "省级" },
                  { value: "专业机构", label: "专业机构" },
                ]}
                onChange={setLevel}
              />
              <Button
                type="button"
                variant={onlyStarred ? "primary" : "secondary"}
                aria-pressed={onlyStarred}
                onClick={() => setOnlyStarred((v) => !v)}
              >
                <Star size={16} aria-hidden="true" />重点关注 ({stars.size})
              </Button>
            </div>

            {/* Matched Official Agencies Grid */}
            {matchedAgencies.length > 0 ? (
              <ul aria-label="官方机构直达列表" className="mt-3 grid gap-2.5 [@container(min-width:40rem)]:grid-cols-2">
                {matchedAgencies.map((agency) => {
                  const starred = stars.has(agency.id);
                  const href = safeWebHref(agency.url);
                  return (
                    <li key={agency.id} className="zone-core-record-card flex flex-col justify-between gap-2 rounded-card p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Building2 size={16} className="shrink-0 text-accent" aria-hidden="true" />
                            <span className="text-ui font-semibold text-white">{agency.name}</span>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            <Tag>{agency.category}</Tag>
                            <Tag>{agency.level}</Tag>
                            <span className="text-caption text-text-3">{agency.region}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={starred ? `取消关注${agency.name}` : `星标关注${agency.name}`}
                          aria-pressed={starred}
                          onClick={() => toggleStar(agency.id)}
                          className={`rounded-full p-1.5 transition-colors focus-visible:outline-focus ${
                            starred ? "text-accent" : "text-text-3 hover:text-white"
                          }`}
                        >
                          <Star size={16} fill={starred ? "currentColor" : "none"} aria-hidden="true" />
                        </button>
                      </div>
                      <p className="text-caption leading-relaxed text-text-2">{agency.focus}</p>
                      {href && (
                        <div className="pt-1">
                          <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClasses({ variant: "text", size: "sm" })}>
                            进入官网<ExternalLink size={16} aria-hidden="true" />
                          </a>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-3 rounded-card bg-surface-2 px-3 py-4 text-caption text-text-2">
                当前筛选下没有匹配的官方机构；下方同步展示本专区已收录的政策动态。
              </p>
            )}
          </Section>
        </Card>
      )}

      <ZoneSourceWorkbench zoneId={zoneId} role={policyRole} from={from} active={active} sectionTitle="本专区政策动态" />
    </div>
  );
}
