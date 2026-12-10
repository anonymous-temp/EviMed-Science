import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface SidebarSlots {
  hosts: Record<string, HTMLElement | null>;
  present: Record<string, number>;
  setHost: (name: string, host: HTMLElement | null) => void;
  register: (name: string) => () => void;
}

const SidebarSlotContext = createContext<SidebarSlots | null>(null);

/** Embedded pages have no host sidebar and provide one compact navigation entry in their header. */
export function useSidebarSlotEnabled(): boolean {
  return useContext(SidebarSlotContext) !== null;
}

/** Route-owned controls retain their state and context while rendering inside the global sidebar. */
export function SidebarSlotProvider({ children, disabled = false }: { children: ReactNode; disabled?: boolean }) {
  const [hosts, setHosts] = useState<SidebarSlots["hosts"]>({});
  const [present, setPresent] = useState<SidebarSlots["present"]>({});
  const setHost = useCallback((name: string, host: HTMLElement | null) => {
    setHosts(current => current[name] === host ? current : { ...current, [name]: host });
  }, []);
  const register = useCallback((name: string) => {
    setPresent(current => ({ ...current, [name]: (current[name] ?? 0) + 1 }));
    return () => setPresent(current => ({ ...current, [name]: Math.max(0, (current[name] ?? 0) - 1) }));
  }, []);
  const value = useMemo(() => ({ hosts, present, setHost, register }), [hosts, present, setHost, register]);
  return <SidebarSlotContext.Provider value={disabled ? null : value}>{children}</SidebarSlotContext.Provider>;
}

/** Keep this host mounted when its section is collapsed so filter popovers and draft state are not recreated. */
export function SidebarSlotOutlet({ name, fallback }: { name: string; fallback?: ReactNode }) {
  const slots = useContext(SidebarSlotContext);
  const setHost = slots?.setHost;
  const ref = useCallback((host: HTMLDivElement | null) => { setHost?.(name, host); }, [setHost, name]);
  return <>
    <div ref={ref} data-sidebar-slot={name} />
    {!slots?.present[name] && fallback}
  </>;
}

/** Without a host shell, the route may supply its own compact, accessible entry. */
export function SidebarSlotContent({ name, children, fallback = null }: { name: string; children: ReactNode; fallback?: ReactNode }) {
  const slots = useContext(SidebarSlotContext);
  const register = slots?.register;
  useLayoutEffect(() => register?.(name), [register, name]);
  if (!slots) return fallback;
  const host = slots.hosts[name];
  return host ? createPortal(children, host) : null;
}
