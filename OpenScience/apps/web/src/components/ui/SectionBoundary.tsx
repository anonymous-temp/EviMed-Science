import { Component, type ErrorInfo, type ReactNode } from "react";
import { LoadError } from "@/components/cards/LoadError";

/**
 * Component: SectionBoundary; rules: DESIGN.md "One failing part affects only itself".
 * Anatomy: its children, or — when they throw while rendering — one inline failure with 重试 in their place.
 * Variants: `what` names the part in the failure (「这一页」, 「这张图」, 「这篇正文」…); `marker` puts a data attribute on the failure for walks.
 * States: rendering, failed (retry renders the children again), reset when `resetKey` changes (a new tab or item is a new attempt).
 * Hit area: LoadError's retry button.
 * Keyboard: native button activation.
 * Long content: the children's own.
 * Theme: LoadError's error roles.
 * Responsive: the children's own.
 * Verification: SectionBoundary.test.tsx — a throwing child leaves its siblings rendered.
 *
 * A tab, a chart, a reader or a drawer whose part receives a shape it cannot draw shows one failure in its own place; the rest of the
 * page, the header and the navigation stay (2026-12-11, generalised from the 虚拟临床研究 tab boundary of 2026-09-29). The cause goes to
 * the console, never swallowed (principle 19).
 */
export class SectionBoundary extends Component<{ children: ReactNode; what?: string; marker?: string; resetKey?: unknown }, { failed: boolean; key: unknown }> {
  override state = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: { resetKey?: unknown }, state: { failed: boolean; key: unknown }) {
    return Object.is(props.resetKey, state.key) ? null : { failed: false, key: props.resetKey };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("SectionBoundary", this.props.what ?? "", error, info.componentStack);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    const marker = this.props.marker ? { [`data-${this.props.marker}`]: "" } : {};
    return (
      <div data-section-error="" {...marker}>
        <LoadError message={`${this.props.what ?? "这部分内容"}暂时显示不出来，其余部分不受影响。`} onRetry={() => this.setState({ failed: false })} />
      </div>
    );
  }
}
