import { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { BellRing, Folder, Gauge, Palette, Plug, Puzzle, UserRound, type LucideIcon } from "lucide-react";
import { fetchImStatus } from "@/lib/imClient";
import { useResearchBilling } from "@/lib/useResearchBilling";
import { PageShell } from "@/components/layout/PageShell";
import { navItemClasses } from "@/components/ui/NavItem";
import { AccountSection } from "@/components/settings/AccountSection";
import { AppearanceSection } from "@/components/settings/AppearanceSection";
import { ConnectorsSection } from "@/components/settings/ConnectorsSection";
import { NotificationsSection } from "@/components/settings/NotificationsSection";
import { ProjectsSection } from "@/components/settings/ProjectsSection";
import { UsageSection } from "@/components/settings/UsageSection";

type SectionKey = "account" | "appearance" | "notifications" | "usage" | "connectors" | "projects";

interface Section {
  /** The `?tab=` value. Stable: it is in links people keep and in the server's own copy. */
  key: SectionKey;
  label: string;
  /** What the section is called on a deployment that bills research, where its label names billing. */
  billingLabel?: string;
  icon: LucideIcon;
}

const SECTIONS: readonly Section[] = [
  { key: "account", label: "账户", icon: UserRound },
  { key: "appearance", label: "外观", icon: Palette },
  { key: "notifications", label: "通知", icon: BellRing },
  { key: "usage", label: "用量", billingLabel: "额度", icon: Gauge },
  { key: "connectors", label: "数据源", icon: Plug },
  { key: "projects", label: "项目", icon: Folder },
];

/** 技能与插件 is a page of its own, linked from this column and the sidebar. */
const EXTENSIONS_ENTRY = { label: "技能与插件", to: "/app/extensions/installed", icon: Puzzle };

/**
 * 「设置」 (2026-09-23 plan §5.9, mockup m11): one page in the column every
 * page shares, a section column on its left — 账户 · 外观 · 通知 · 用量 · 数据源
 * · 项目 — and the chosen section beside it, in groups named outside one box,
 * one item per row.
 *
 * The column holds the settings and nothing else (R19, audit D C4/C7): 插件 and
 * 技能 have their own page (`/app/extensions`), reached from this column or the sidebar, and
 * 运维 left on its own route (`/app/ops`, operators only) — `?tab=ops` is its
 * old address and lands there.
 *
 * It was 「账户与设置」: a title, a sentence reciting the tab names, and a
 * strip of underlined tabs over bodies in a narrower column than the header.
 * The address stays `/app/account` and each section keeps its `?tab=` value,
 * so the sidebar's gear, 「查看用量」 (`?tab=usage`), the server's own copy
 * (「设置 → 数据源」) and bookmarks all land where they did; no value opens
 * 账户, which is what the gear promises.
 *
 * 用量 is named by the deployment: it reads 额度 only where research billing
 * is on, and only once the deployment has said so (`useResearchBilling`), so a
 * deployment without billing never shows the word, not even while it loads.
 */
export function AccountPage() {
  const [params] = useSearchParams();
  const { enabled: billing } = useResearchBilling();
  // Feishu exists only where the deployment runs the IM module (it is dealt
  // with under 通知): a row for a switched-off subsystem would offer a scan
  // that cannot work.
  const [imEnabled, setImEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchImStatus().then((status) => { if (active) setImEnabled(status.enabled); }).catch(() => {});
    return () => { active = false; };
  }, []);

  if (params.get("tab") === "ops") return <Navigate to="/app/ops" replace />;
  const active = SECTIONS.find((section) => section.key === params.get("tab")) ?? SECTIONS[0];

  return (
    <div data-settings-canvas="" className="h-full min-h-0">
    <PageShell title="设置" fullWidthStickyChrome>
      <div className="flex flex-col gap-6 md:flex-row md:gap-10">
        <nav aria-label="设置分区" className="min-w-0 rounded-panel border border-border bg-surface p-2 md:w-48 md:shrink-0 md:self-start">
          <ul className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
            {SECTIONS.map((section) => {
              const selected = section.key === active.key;
              const Icon = section.icon;
              return (
                <li key={section.key} className="shrink-0">
                  <Link
                    to={section.key === "account" ? "/app/account" : `/app/account?tab=${section.key}`}
                    replace
                    aria-current={selected ? "page" : undefined}
                    // The sidebar's navigation item (spec §20.6): one look for
                    // a column of places, where this was a 32 px one of its own.
                    className={navItemClasses({ current: selected, variant: "page", className: "whitespace-nowrap" })}
                  >
                    <Icon size={20} aria-hidden="true" className={selected ? "text-accent" : "text-text-3"} />
                    <span>{billing && section.billingLabel ? section.billingLabel : section.label}</span>
                  </Link>
                </li>
              );
            })}
            <li className="shrink-0">
              <Link to={EXTENSIONS_ENTRY.to} className={navItemClasses({ current: false, className: "whitespace-nowrap" })}>
                <EXTENSIONS_ENTRY.icon size={16} aria-hidden="true" className="text-text-3" />
                {EXTENSIONS_ENTRY.label}
              </Link>
            </li>
          </ul>
        </nav>
        <div className="min-w-0 flex-1">
          {active.key === "account" && <AccountSection />}
          {active.key === "appearance" && <AppearanceSection />}
          {active.key === "notifications" && <NotificationsSection imEnabled={imEnabled} />}
          {active.key === "usage" && <UsageSection />}
          {active.key === "connectors" && <ConnectorsSection />}
          {active.key === "projects" && <ProjectsSection />}
        </div>
      </div>
    </PageShell>
    </div>
  );
}
