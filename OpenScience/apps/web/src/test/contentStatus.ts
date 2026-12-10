import { waitFor, within } from "@testing-library/react";

/** Upstream buttons own empty live regions; product feedback must contain actual text or an accessible label. */
export function contentStatuses(root: HTMLElement = document.body): HTMLElement[] {
  return within(root).queryAllByRole("status").filter(status => status.textContent?.trim() || status.getAttribute("aria-label")?.trim() || status.getAttribute("aria-labelledby")?.trim());
}

/** Preserve the unique-status assertion while excluding unused empty button regions. */
export function queryContentStatus(root: HTMLElement = document.body): HTMLElement | null {
  const statuses = contentStatuses(root);
  if (statuses.length > 1) throw new Error(`Expected one content-bearing status, found ${statuses.length}`);
  return statuses[0] ?? null;
}

export function findContentStatus(root: HTMLElement = document.body): Promise<HTMLElement> {
  return waitFor(() => {
    const status = queryContentStatus(root);
    if (!status) throw new Error("Expected content-bearing status feedback");
    return status;
  });
}

export function getContentStatus(root: HTMLElement = document.body): HTMLElement {
  const status = queryContentStatus(root);
  if (!status) throw new Error("Expected content-bearing status feedback");
  return status;
}
