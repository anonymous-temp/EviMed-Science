import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/cn";
import type { ZoneDetail } from "@/lib/evidenceTopicClient";
import { fetchZoneTrialWorkspace } from "@/lib/evidenceZoneWorkspaceClient";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { ZoneTrialWorkbench } from "./ZoneTrialWorkbench";
import { ZonePackageWorkbench } from "@/components/evidence-zone/ZonePackageWorkbench";
import { ZoneCongressWorkbench } from "./ZoneCongressWorkbench";
import { ZoneProductWorkbench } from "./ZoneProductWorkbench";
import { ZoneCatalogWorkbench } from "./ZoneCatalogWorkbench";
import { ZoneAccessWorkbench } from "./ZoneAccessWorkbench";
import { ZonePolicyWorkbench } from "./ZonePolicyWorkbench";
import { zoneCoreFunction, type ZoneCoreFunctionKey } from "./zoneCoreFunctions";
import { orbitStationPosition, ZoneCoreNavigation } from "./ZoneCoreNavigation";

export { ZoneCoreNavigation } from "./ZoneCoreNavigation";

function ZoneCoreCockpit({
  zone,
  path,
  from,
  active,
  selected,
  heading,
  inline = false,
  onSelect,
  onBack,
}: {
  zone: ZoneDetail;
  path: string;
  from: { to: string; label: string };
  active: boolean;
  selected: ZoneCoreFunctionKey | undefined;
  heading: string;
  inline?: boolean;
  onSelect?: (key: ZoneCoreFunctionKey) => void;
  onBack?: () => void;
}) {
  const feature = selected ? zoneCoreFunction(selected) : undefined;
  const FeatureIcon = feature?.icon;
  const shell = useRef<HTMLElement>(null);
  const backLink = useRef<HTMLAnchorElement>(null);
  const previous = useRef<ZoneCoreFunctionKey | undefined>(selected);
  const [returningFrom, setReturningFrom] = useState<ZoneCoreFunctionKey | undefined>(undefined);
  const [zoomingIn, setZoomingIn] = useState(false);

  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = selected;
    if (!active || last === selected) return undefined;
    if (selected) {
      setReturningFrom(undefined);
      setZoomingIn(true);
      backLink.current?.focus({ preventScroll: true });
      return undefined;
    }
    if (last) {
      setZoomingIn(false);
      setReturningFrom(last);
      shell.current?.querySelector<HTMLAnchorElement>(`[data-orbit-node="${last}"]`)?.focus({ preventScroll: true });
      const timer = setTimeout(() => setReturningFrom(undefined), 320);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [active, selected]);

  // The comparison response also contains every field needed by the pipeline.
  // In inline overview mode, defer fetching until a user actually opens a module.
  const trials = useEvidenceZoneData(
    `workspace-trials:${zone.id}:${zone.revision}`,
    signal => fetchZoneTrialWorkspace(zone.id, "comparison", "", signal),
    { enabled: !inline || Boolean(selected) },
  );

  const zoomOrigin = orbitStationPosition(selected);
  const zoomStyle = selected
    ? ({
      "--zoom-origin-x": `${zoomOrigin.x}%`,
      "--zoom-origin-y": `${zoomOrigin.y}%`,
      "--zoom-shift-x": `${((zoomOrigin.x - 50) * 0.22).toFixed(2)}%`,
      "--zoom-shift-y": `${((zoomOrigin.y - 50) * 0.22).toFixed(2)}%`,
    } as CSSProperties)
    : undefined;

  return <section ref={shell} hidden={!active} aria-label="证据驾驶舱" data-theme="dark"
    className="zone-core-shell relative w-full min-w-0 overflow-hidden">
    <div className="evidence-vault-grid pointer-events-none absolute inset-0" aria-hidden="true" />
    <div className="relative">
      {active && !selected && (
        <ZoneCoreNavigation
          path={path}
          zone={zone}
          heading={heading}
          returningFrom={returningFrom}
          onSelect={onSelect}
        />
      )}
      {selected && zoomingIn && (
        <div
          key={`portal:${selected}`}
          aria-hidden="true"
          data-group={feature?.group}
          className="zone-zoom-portal pointer-events-none absolute inset-0"
          style={zoomStyle}
          onAnimationEnd={() => setZoomingIn(false)}
        />
      )}
      <section
        key={selected ? `workbench:${selected}` : "workbench:none"}
        aria-label={feature?.label}
        hidden={!selected}
        data-zooming={selected && zoomingIn ? "true" : undefined}
        style={zoomStyle}
        className={selected ? "zone-workbench-stage" : undefined}
      >
        {selected && feature && FeatureIcon && (
          <header data-group={feature.group} className="zone-core-hero flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-5">
            <div className="flex min-w-0 flex-[1_1_15rem] items-center gap-3">
              <span className="zone-core-hero-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-card">
                <FeatureIcon size={20} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-body font-semibold text-white">{feature.label}</h2>
                {selected !== "product" && <p className="mt-0.5 max-w-measure-body text-caption text-text-2">{feature.available}</p>}
              </div>
            </div>
            <Link
              ref={backLink}
              to={`${path}?tab=functions`}
              onClick={onBack ? (event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                onBack();
              } : undefined}
              className="zone-orbit-back focus-visible:outline-focus"
            >
              <ArrowLeft size={16} aria-hidden="true" />返回核心功能
            </Link>
          </header>
        )}
        <div data-module={selected} className={cn("zone-core-body min-w-0", selected !== "product" && "p-3 sm:p-5")}>
          {(!inline || selected === "pipeline") && (
            <ZoneTrialWorkbench key={`pipeline:${zone.revision}`} zoneId={zone.id} zoneTitle={zone.title} mode="pipeline" active={selected === "pipeline"} defaultRead={trials} />
          )}
          {(!inline || selected === "product") && (
            <ZoneProductWorkbench zoneId={zone.id} revision={zone.revision} path={path} zone={zone} active={selected === "product"} />
          )}
          {(!inline || selected === "directory") && (
            <ZoneCatalogWorkbench zoneId={zone.id} active={selected === "directory"} />
          )}
          {(!inline || selected === "comparison") && (
            <ZoneTrialWorkbench key={`comparison:${zone.revision}`} zoneId={zone.id} zoneTitle={zone.title} mode="comparison" active={selected === "comparison"} defaultRead={trials} />
          )}
          {(!inline || selected === "access") && (
            <ZoneAccessWorkbench zoneId={zone.id} active={selected === "access"} />
          )}
          {(!inline || selected === "package") && (
            <ZonePackageWorkbench zoneId={zone.id} active={selected === "package"} />
          )}
          {(!inline || selected === "congress") && (
            <ZoneCongressWorkbench zone={zone} from={from} active={selected === "congress"} />
          )}
          {(!inline || selected === "policy") && (
            <ZonePolicyWorkbench zoneId={zone.id} from={from} active={selected === "policy"} />
          )}
        </div>
      </section>
    </div>
  </section>;
}

/** The URL selects one of the eight workbenches inside the persistent zone cockpit. */
export function ZoneCoreWorkspace({ zone, path, from, active = true }: {
  zone: ZoneDetail; path: string; from: { to: string; label: string }; active?: boolean;
}) {
  const [params] = useSearchParams();
  const feature = zoneCoreFunction(params.get("function"));
  const selected = active ? feature?.key : undefined;
  return (
    <ZoneCoreCockpit
      zone={zone}
      path={path}
      from={from}
      active={active}
      selected={selected}
      heading="证据驾驶舱"
    />
  );
}

/**
 * Self-contained inline cockpit embedded inside the 概览 tab: clicking any of the 8 stations
 * zooms into that workbench in-place without switching away to the 核心功能 tab.
 */
export function ZoneInlineCoreWorkspace({ zone, path, from }: {
  zone: ZoneDetail; path: string; from: { to: string; label: string };
}) {
  const [selected, setSelected] = useState<ZoneCoreFunctionKey | undefined>(undefined);
  return (
    <ZoneCoreCockpit
      zone={zone}
      path={path}
      from={from}
      active
      selected={selected}
      heading="核心功能"
      inline
      onSelect={setSelected}
      onBack={() => setSelected(undefined)}
    />
  );
}
