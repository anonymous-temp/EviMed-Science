import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Mail, MailOpen, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/cn";
import { sidebarIconSlot, sidebarRowClasses } from "./sidebarRow";
import { fetchInboxUnreadCount, INBOX_CHANGED_EVENT, type InboxUnreadCount } from "@/lib/inboxClient";
import { Tooltip } from "@/components/ui/Tooltip";

/** How often the bell asks while the tab is visible. The route returns two
 *  integers, so a minute is cheap; a change on this page does not wait for it
 *  (`INBOX_CHANGED_EVENT`). */
const POLL_MS = 60_000;

/** The badge's text: the real count to 99, then 「99+」. */
export function unreadBadgeText(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** The bell's accessible name — the number, and the safety share when there is one. */
export function inboxBellLabel({ unreadTotal, safetyUnread }: InboxUnreadCount): string {
  if (unreadTotal <= 0) return "收件箱";
  const safety = safetyUnread > 0 ? `，其中 ${safetyUnread} 条需要优先查看` : "";
  return `收件箱，${unreadTotal} 条未读${safety}`;
}

/**
 * The inbox's envelope, and a small red dot when something is unread.
 *
 * The labelled row carries the same alignment as the account destinations.
 * The small dot stays with its icon and the accessible name includes the exact count.
 *
 * The count is the server's total, not a page length: it used to be
 * `items.length` of one 50-item page, so the badge saturated at 50 and 「99+」
 * could never render. Clinical-safety items are the one class allowed to
 * interrupt, so when any is unread the entry changes shape — a shield instead of
 * an envelope — and says so in its name; the colour only repeats what the shape and
 * the words already carry.
 *
 * A count that cannot be read is no badge, never an error in a sidebar.
 *
 * Anatomy: labelled account menu row, unread dot and polite arrival announcement.
 * Variants: closed unread envelope, open read envelope and clinical-safety shield.
 * States: the server count controls the icon, dot and accessible name.
 * Hit area: full-width sidebar row, with a taller target on narrow screens.
 * Keyboard: native button activation opens the existing inbox route.
 * Long content: the complete count and safety share stay in the accessible name and tooltip.
 * Theme: ordinary unread uses information ink/ground; clinical safety retains danger.
 * Responsive: the same label and icon slot in the drawer and desktop panel.
 * Verification: InboxBell.test.tsx; actual browser, touch and AT acceptance remain separate.
 */
export function InboxBell() {
  const navigate = useNavigate();
  const current = useLocation().pathname.startsWith("/app/inbox");
  const [count, setCount] = useState<InboxUnreadCount>({ unreadTotal: 0, safetyUnread: 0 });
  const [announcement, setAnnouncement] = useState("");
  const previous = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const load = () =>
      fetchInboxUnreadCount()
        .then((value) => {
          if (!active) return;
          setCount(value);
          // Announce arrivals only. Re-reading the same number every minute
          // would make a screen reader repeat it for as long as the tab is open.
          if (previous.current != null && value.unreadTotal > previous.current) {
            setAnnouncement(`收到 ${value.unreadTotal - previous.current} 条新通知`);
          }
          previous.current = value.unreadTotal;
        })
        .catch(() => { /* isolated: no badge rather than a broken sidebar */ });
    void load();
    // Only while someone is looking: a badge nobody can see is spend with no
    // reader (2026-09-16 review, D3).
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    const onChanged = () => { void load(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(INBOX_CHANGED_EVENT, onChanged);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(INBOX_CHANGED_EVENT, onChanged);
    };
  }, []);

  const unread = count.unreadTotal;
  const safety = count.safetyUnread > 0;
  const Icon = safety ? ShieldAlert : unread > 0 ? Mail : MailOpen;
  return (
    <>
      <Tooltip content={inboxBellLabel(count)} kind="label">
        <button
          type="button"
          onClick={() => navigate("/app/inbox")}
          aria-label={inboxBellLabel(count)}
          data-safety={safety || undefined}
          aria-current={current ? "page" : undefined}
          className={sidebarRowClasses(current)}
        >
          <span className={cn(sidebarIconSlot, "relative rounded", safety ? "bg-danger-soft text-danger" : unread ? "bg-info-soft text-info" : "text-text-2")}>
            <Icon size={16} aria-hidden="true" />
            {unread > 0 && <span aria-hidden="true" className="pointer-events-none absolute -right-0.5 -top-0.5 size-2 rounded-full bg-unread ring-2 ring-surface" />}
          </span>
          <span>收件箱</span>
        </button>
      </Tooltip>
      <span className="sr-only" aria-live="polite">{announcement}</span>
    </>
  );
}
