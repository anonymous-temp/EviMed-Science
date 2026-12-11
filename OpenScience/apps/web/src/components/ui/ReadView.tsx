import type { ReactNode } from "react";
import { LoadError } from "@/components/cards/LoadError";
import type { ReadState } from "@/lib/useRead";

/**
 * Component: ReadView; rules: DESIGN.md "Three read states".
 * Anatomy: the data, the truly-empty view, or the failure with its retry — never an empty list for a read that did not happen.
 * Variants: `empty` may be null (a section that has nothing to show draws nothing — only once the read said so).
 * States: loading (`loading`, or the previous data while a refresh runs), data, empty, failed (with the previous data, when there is any,
 *   under the failure).
 * Hit area: LoadError's retry button.
 * Keyboard: native button activation.
 * Long content: the caller's children.
 * Theme: LoadError's error roles.
 * Responsive: the caller's layout.
 * Verification: ReadView.test.tsx renders the failed, empty and data states.
 */
export function ReadView<T>({ state, what, onRetry, empty = null, loading = null, children }: {
  state: ReadState<T>;
  /** What was read, as the failure names it: 「暂时读不到{what}。」 */
  what: string;
  onRetry: () => void;
  empty?: ReactNode;
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (state.kind === "data") return <>{children(state.data)}</>;
  if (state.kind === "empty") return <>{empty}</>;
  if (state.kind === "loading") return <>{state.previous !== undefined ? children(state.previous) : loading}</>;
  return <>
    <LoadError message={state.previous !== undefined ? `${what}没有更新，显示上次读到的内容。` : `暂时读不到${what}。`} onRetry={onRetry} />
    {state.previous !== undefined && children(state.previous)}
  </>;
}
