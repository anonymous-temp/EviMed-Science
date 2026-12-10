/**
 * Below Tailwind's `lg` the sidebar is a drawer over the page; from `lg` up it is a column beside it. One string, because the shell
 * (which draws it that way) and the store (which keeps only the column's state) must agree on where the line is.
 */
export const SIDEBAR_DRAWER_QUERY = "(max-width: 1023px)";

/** Close sidebar-owned portal layers when the transient navigation preview is dismissed. */
export const SIDEBAR_PREVIEW_CLOSED = "evimed:sidebar-preview-closed";

/** Open the account-wide project/conversation search dialog, including from scoped studies. */
export const SIDEBAR_SEARCH_REQUESTED = "evimed:sidebar-search-requested";
