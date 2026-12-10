/** Atmospheric orbital geometry and precision micro-grid anchoring the dark login showcase stage. */
export function LoginBackground() {
  return (
    <div className="auth-stage-backdrop" aria-hidden="true">
      <div className="auth-stage-grid" />
      <svg className="auth-stage-orbit" viewBox="0 0 880 880" fill="none" focusable="false">
        <g stroke="currentColor" strokeLinecap="round">
          <circle className="auth-orbit-ring auth-orbit-ring--outer" cx="440" cy="440" r="390" />
          <circle className="auth-orbit-ring auth-orbit-ring--mid" cx="440" cy="440" r="304" />
          <circle className="auth-orbit-ring auth-orbit-ring--inner" cx="440" cy="440" r="218" />
          <path className="auth-orbit-arc" d="M214 122a390 390 0 0 1 462 12" />
          <path className="auth-orbit-arc auth-orbit-arc--secondary" d="M744 468a304 304 0 0 1-178 248" />
          <path className="auth-orbit-axis" d="M440 28v34m0 756v34M28 440h34m756 0h34" />
          <circle className="auth-orbit-star" cx="214" cy="122" r="3.5" fill="currentColor" />
          <circle className="auth-orbit-star" cx="676" cy="134" r="3" fill="currentColor" />
          <circle className="auth-orbit-star" cx="744" cy="468" r="3.5" fill="currentColor" />
          <circle className="auth-orbit-star" cx="566" cy="716" r="2.5" fill="currentColor" />
        </g>
      </svg>
    </div>
  );
}
