/**
 * The hosted shell of the kernel's browser application: brand, the left
 * column, the document's identity, and the stylesheet for what no token or
 * slot reaches.
 *
 * The kernel's web client is a slot system: packages declare slots
 * (`sidebar.brand.mark`, `conversation.hero.brand.mark`, ...) and any plugin
 * may occupy one. Its own brand package fills them only in an `official`
 * build, and its README says a deployment with its own identity "composes a
 * different package into the same slots instead". This body is that package,
 * in the same shape as the official one.
 *
 * What it does, and why each is here rather than in our own page:
 *
 *  - The left column. `sidebar` is the whole navigation column, and the layout
 *    package's own contract says occupying it replaces that column rather than
 *    adding to it. The hosted product has one navigation, in the shell around
 *    this frame; the kernel's second one — brand, new session, workspace tree,
 *    session list — was the same information under different words beside it.
 *  - Brand. The EviMed mark occupies the sidebar mark, the sidebar name and
 *    the conversation hero; the kernel's fish and wordmark fall back only
 *    where nothing occupies the slot. The two sidebar brand seats are declared
 *    by the column this body replaces, so they are dead while the column is
 *    shadowed — kept because they are what the page falls back to if that
 *    registration ever does not take, and the kernel's own wordmark appearing
 *    there would be worse than dead code.
 *  - Surfaces the hosted deployment does not offer. The hero's workspace
 *    picker slot is occupied by nothing, because a project's workspace is
 *    bound by the control plane and `workspace/create` is refused for any
 *    other path. Hiding a control is presentation; the refusal lives in
 *    `@evimed/domain`'s runtime-UI surface and does not depend on this body.
 *  - Links in an answer. A plain click on an external http(s) link in an
 *    answer's prose opens the reader's own browser tab (2026-10-27), where the
 *    chat's own default would open its sidebar browser; see `answerLinkToOpen`.
 *
 * The language pack is its own body (`runtimeUiLocale.mjs`), so either can be
 * switched off without the other.
 *
 * @module @evimed/harness-port/runtime-ui-shell
 */

/** Services this body needs: the slot registry. */
export const inject = ['slots'];

/**
 * The kernel client version the stylesheet's selectors were read against.
 *
 * The rules below reach the frame's layout through CSS-module class suffixes
 * (`_sidebarCol`) and stable data attributes, none of which the kernel
 * promises. A test holds this pin to the kernel pin in `deps-version.json`, so
 * moving the kernel forces someone to re-read the layout before the rules ship
 * against markup they were not written for.
 *
 * Re-read at 0.2.0-rc.2 (2026-10-14): every CSS-module class suffix below
 * (`_sidebarCol`, `_centerCol`, `_rightbarCol`, `_overlayLayer`, `_handle`,
 * `_dock`, `_hero`, `_embeddedBody`, `_scroll`, `_previewBadge`, and since 2026-11-01 the blank conversation's `_scrollBody`, `_composerStack` and `_headline`, measured on the live frame at 432 px) is in the new
 * client bundles under the same hashed name, and the composer was measured at
 * 1512 and 390 px in a real frame (room under the card, one toolbar line, no
 * statistics for a researcher). Re-read at 0.2.1-rc.2 (2026-10-17): the same ten
 * suffixes carry the same hashed names in ui-layout, ui-conversation, ui-chat and
 * ui-sidebar-right as at 0.2.0-rc.2, and the frame was walked at both sizes on a live
 * 0.2.1-rc.2 kernel. Read for the three rules about the bundles beside the kernel
 * (2026-10-19, the Mermaid toolbars, the goal bar and the `/` menu's skill rows): the
 * markup they name is in the pinned bundles, ui-skill (`skill` source, option ids
 * `dsh-slash-option-skill-<n>`) and ui-input-trigger (`_itemDescription`) of this pin.
 * Re-read at 0.2.1-rc.5 (2026-11-01): the eight client packages whose bundles changed since rc.2 carry the same
 * hashed name for every suffix the rules below name (compared package by package, none added or removed; ui-layout,
 * the owner of `_sidebarCol`, `_centerCol`, `_rightbarCol`, `_overlayLayer` and `_handle`, is byte-identical), and
 * `data-composer-stat`, `data-composer-dock`, `data-conversation-scroll` and `data-turn-tail` are in the new bundles.
 * Re-read at 0.2.2-rc.1 (2026-11-04): every suffix the rules name is in the client bundles of this pin (`_brand`, `_goalId` and
 * `_hostStatus` in the brand and LoopX bundles they always were), and the frame was opened on a live kernel at 1440 and 390 px.
 * 0.3.0-rc.2 opens compaction details separately. Drop the former inline body and sticky header selectors. Repeat both live walks before release.
 * Re-read at 0.3.0-rc.4 (2026-12-18): every layout, conversation, chat, sidebar-right, schedule, skills and primitives
 * client bundle is byte-identical to 0.3.0-rc.2; `ui-sidebar` changed only its build version string, `ui-tool` changed
 * only `terminal-card-model.ts` one-shot Bash detection when `description` is omitted, and `ui-user-questions` /
 * `ui-approval` added only blocking-timeout countdown state. Every CSS-module class suffix and data attribute below is
 * unchanged in the 0.3.0-rc.4 bundles; repeat both live walks (1440 and 390 px) before release.
 */
export const GEOMETRY_KERNEL_PIN = '0.3.0-rc.4';

/* >>> generated brand identity — run `pnpm tokens:css` <<< */
/** @returns {{ path: string, light: string, dark: string }} */
export function evimedBrand() {
  return {"path":"M25.90815,23.256664C25.054619,23.182293,24.197218,23.349596,23.438427,23.738579C23.411322,23.752701,23.384216,23.766823,23.357563,23.782711C22.534473,24.199753,20.908171,24.509554,19.025724,23.62207C17.077774,22.703695,16.41641,21.627775,16.224869,20.586273C16.221706,20.570385,16.219446,20.554499,16.216736,20.53861C16.206797,20.443727,16.195503,20.349285,16.181952,20.255726C16.050491,18.479437,17.721972,17.884987,18.783587,18.297174C19.26556,18.528656,19.808887,18.609289,20.339489,18.528082C20.87009,18.446875,21.362139,18.207779,21.748552,17.843391C22.134966,17.479004,22.396936,17.007059,22.498745,16.491907C22.600554,15.976755,22.537243,15.443466,22.31745,14.964748C22.097656,14.486031,21.732075,14.085183,21.270552,13.81686C20.809029,13.548537,20.274021,13.425796,19.738478,13.465372C19.202934,13.504949,18.692919,13.704919,18.277967,14.038013C17.863016,14.371108,17.56332,14.821119,17.419748,15.32669C17.091778,16.50853,15.486706,17.312603,14.200571,16.100313C14.131454,16.024406,14.06098,15.950267,13.9887,15.877008C13.369802,15.147516,12.859324,13.470082,13.404137,11.80721C13.95437,10.121831,14.959513,8.8804121,16.148973,8.4426289C16.991545,8.111434,17.711275,7.538054,18.212875,6.7984047C18.714476,6.0587554,18.974283,5.1877217,18.957907,4.3006277C18.94153,3.4135337,18.64974,2.5522194,18.121164,1.8307204C17.592588,1.1092215,16.85216,0.56156796,15.997911,0.26026851C15.143663,-0.041030917,14.215886,-0.081765488,13.337415,0.14345792C12.458943,0.36868134,11.671212,0.84924006,11.078514,1.5215089C10.485816,2.1937778,10.116108,3.0260487,10.018336,3.9081309C9.9205647,4.7902131,10.099341,5.6805029,10.530998,6.4611273C11.366286,7.9823375,10.859874,10.071519,10.175922,11.258213C9.3008804,12.776775,6.8754287,13.396823,5.342186,13.970973C5.342186,13.970973,5.2274413,14.015104,5.2274413,14.015104C5.2274413,14.015104,5.2071123,14.023048,5.2071123,14.023048C5.1700687,14.03717,5.1330252,14.051734,5.0964332,14.06718C5.0964332,14.06718,5.0688767,14.078212,5.0688767,14.078212C4.0736976,14.468721,3.1680443,15.048843,2.404707,15.78476C1.6413695,16.520678,1.0356189,17.397669,0.62276512,18.364614C0.20991135,19.33156,-0.0017865563,20.369114,0.000011356496,21.416798C0.0018092693,22.464481,0.21706709,23.501335,0.63323724,24.466923C1.0494074,25.43251,1.6581641,26.307512,2.4240232,27.040926C3.1898823,27.77434,4.0975218,28.351494,5.0940356,28.738741C6.0905495,29.125988,7.1560016,29.315584,8.2282867,29.296478C9.3005714,29.277372,10.358237,29.049948,11.339633,28.627459C12.661005,28.145544,15.397712,25.910288,17.528622,26.402794C19.091681,26.764231,20.714371,27.658331,21.35631,29.253681C21.65369,29.976336,22.142946,30.608458,22.773657,31.084902C23.404367,31.561346,24.153719,31.864882,24.94449,31.964224C25.735262,32.063568,26.538847,31.955122,27.272434,31.650072C28.006021,31.345022,28.643074,30.854401,29.117945,30.228762C29.592815,29.603123,29.888323,28.865099,29.97402,28.090748C30.059717,27.316397,29.932505,26.53373,29.605484,25.823399C29.278463,25.113068,28.763468,24.500767,28.113571,24.049601C27.463675,23.598434,26.702383,23.324722,25.90815,23.256664ZM11.563702,21.652929C11.505032,22.307665,11.248938,22.930702,10.827804,23.443254C10.40667,23.955807,9.8394098,24.334856,9.1977577,24.532467C8.5561056,24.730078,7.8688779,24.737377,7.2229786,24.553442C6.5770793,24.369507,6.0015168,24.002598,5.5690742,23.499111C5.1366315,22.995625,4.8667302,22.378178,4.7935004,21.724842C4.7202706,21.071507,4.847002,20.411631,5.1576681,19.828657C5.4683342,19.245684,5.9489818,18.765795,6.5388322,18.449675C7.1286826,18.133554,7.8012424,17.995403,8.4714651,18.052689C9.3701944,18.129622,10.200845,18.552124,10.780732,19.227278C11.36062,19.902431,11.642257,20.774946,11.563702,21.652929Z","light":"#0a5dc1","dark":"#8fb5ea"};
}
/* <<< generated brand identity >>> */

/** The favicon follows the browser theme even outside the hosted shell. */
export function evimedFavicon() {
  const { path, light, dark } = evimedBrand();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>path{fill:${light}}@media(prefers-color-scheme:dark){path{fill:${dark}}}</style><path transform="translate(1 0)" d="${path}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The same icon, for callers outside the frame. */
export const EVIMED_FAVICON = evimedFavicon();

/**
 * The stylesheet: layout the frame computes from its own store, and controls
 * this deployment does not offer. Presentation only; every rule is a hide or a
 * placement, and a renamed class upstream costs the rule, not the page.
 *
 * @param {string} pin the kernel version the selectors were read against
 * @param {boolean} [operator] whether the host exposes operator statistics
 * @param {Record<string, {light: string, dark: string}>} [tokens] the build-time vocabulary from the design-token package
 * @returns {string}
 */
export function shellStylesheet(pin, operator = false, tokens = {}) {
  // The general starter seat is mounted only on the kernel's blank, unbound conversation.
  const home = '[class*="_composerStack"]:has([data-evimed-general-home])';
  const page = '[data-conversation-content]:has([data-evimed-general-home])';
  const card = `${home} [data-composer-card]`;
  const trajectoryRow = 'table[data-scroll-ready] > tbody > tr[data-kind]:not([data-request-only="true"])';
  // The home also honors these colors when the optional native theme body is off.
  const palette = Object.entries(tokens).filter(([name]) => name.startsWith('--evimed-home-'))
    .map(([name, { light, dark }]) => `${name}:light-dark(${light},${dark})`).join(';');
  const homeSurface = `${page},[data-phase="hero"]:has([data-evimed-general-home])`;
  return [
    `/* evimed-shell: selectors read against dsh-client ${pin} */`,
    // Give unstyled native controls a rounded fill without overriding a control's own pill, circle or custom radius.
    ':where(button,a[href],summary,[role="button"],[role="option"],[role^="menuitem"],[role="tab"]){border-radius:var(--dsw-radius-sm,8px)}',
    // The trajectory table paints hover on the row. Paint the cells instead so both outer corners stay round;
    // the native request-boundary control, virtual spacers, selected state and its floating tooltip retain their behavior.
    `${trajectoryRow}:is(:hover,[data-selected="true"]){background:transparent!important}`,
    `${trajectoryRow} > td{box-shadow:inset 0 -1px 0 var(--dsw-alias-border-l1)}`,
    `${trajectoryRow}:hover:not([data-selected="true"]):not(:has([class*="_requestBoundaryControl"]:hover)) > td{background-color:var(--dsw-alias-interactive-bg-hover)}`,
    `${trajectoryRow}[data-selected="true"] > td{background:var(--dsw-alias-interactive-bg-active)}`,
    `${trajectoryRow}[data-selected="true"] > td [class$="_contentText"]{color:var(--dsw-alias-label-primary);font-weight:500}`,
    `${trajectoryRow} > td:first-child{padding-left:10px;border-start-start-radius:var(--dsw-radius-sm,8px);border-end-start-radius:var(--dsw-radius-sm,8px)}`,
    `${trajectoryRow} > td:last-child{padding-right:10px;border-start-end-radius:var(--dsw-radius-sm,8px);border-end-end-radius:var(--dsw-radius-sm,8px)}`,
    // Existing conversation styling remains separate from the run view below.
    '[data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"]){position:absolute;inset:0 0 auto 0;z-index:12;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);grid-template-rows:auto;align-items:center;column-gap:12px;row-gap:0;min-height:44px;padding:6px 20px;background:light-dark(rgb(255 255 255 / 48%),rgb(15 21 32 / 58%));backdrop-filter:blur(18px) saturate(190%);-webkit-backdrop-filter:blur(18px) saturate(190%);border-bottom:1px solid light-dark(rgb(255 255 255 / 78%),rgb(255 255 255 / 8%));box-shadow:0 1px 0 light-dark(rgb(15 23 42 / 5%),transparent),0 8px 24px -16px light-dark(rgb(15 23 42 / 10%),rgb(0 0 0 / 45%))}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [data-conversation-header-leading]:not(:has(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *)){display:none}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [data-conversation-header-leading]{grid-column:1;grid-row:1;justify-self:start;align-self:center;z-index:2;margin:0}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_titleRow"]{display:contents}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_tabs"]:has(> [data-conversation-tabs]){grid-column:2;grid-row:1;order:2;justify-self:center;align-self:center;display:inline-flex;flex-wrap:nowrap;width:fit-content;gap:4px;margin:0;padding:0}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_titleCluster"]{grid-column:1;grid-row:1;justify-self:stretch;align-self:center;min-width:0;flex:1 1 0}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])):has([data-conversation-header-leading] :is(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *)) [class$="_titleCluster"]{padding-left:40px}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_crumbCurrent"]{max-width:min(460px,100%);padding:2px 6px;font-size:13.5px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_headerUtilities"]:not(:has(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *)){display:none}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [data-conversation-header-corner]:not(:has(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *)){display:none}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) :is([class$="_headerUtilities"],[data-conversation-header-corner]){grid-column:3;grid-row:1;justify-self:end;align-self:center;margin:0}',
    ':is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_headerUtilities"]:has(~ [data-conversation-header-corner] :is(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *)){margin-right:40px}',
    '@media (max-width:640px){[data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"]){display:flex;gap:8px;padding:6px 12px}:is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [data-conversation-header-leading]{order:0}:is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])):has([data-conversation-header-leading] :is(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *)) [class$="_titleCluster"]{padding-left:0}:is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_titleCluster"]{order:1}:is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) :is([data-conversation-tabs],[role="tablist"]){order:2}:is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [class$="_headerUtilities"]{order:3;margin-right:0}:is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"])) [data-conversation-header-corner]{order:4}}',
    '[data-phase="active"]:has(header[data-window-drag] [data-conversation-tabs]) [class$="_scroll"]:has(> [data-chat-flow]){padding-top:60px}',
    '[data-phase="active"]:has(header[data-window-drag] [data-conversation-tabs]) [data-conversation-content]:has([data-conversation-composer-overlay]){padding-top:52px}',
    '[data-phase="active"]:has(header[data-window-drag] [data-conversation-tabs]) [data-conversation-scroll]{scroll-padding-top:52px}',
    '[data-phase="active"]:has(header[data-window-drag] [data-conversation-tabs]) [data-conversation-scroll]::-webkit-scrollbar-track{margin-top:46px}',
    '[data-phase="active"]:has(header[data-window-drag] [data-conversation-tabs]) [data-open] [data-disclosure-header]{top:44px}',
    '[data-content-phase="active"] [data-conversation-content]:not(:has([data-evimed-general-home])),[data-conversation-content][data-content-phase="active"]:not(:has([data-evimed-general-home])){background:radial-gradient(880px 360px at 14% 0%,light-dark(rgb(10 93 193 / 9%),rgb(59 130 246 / 16%)),transparent 62%),radial-gradient(760px 340px at 88% 14%,light-dark(rgb(99 102 241 / 8%),rgb(99 102 241 / 14%)),transparent 62%),radial-gradient(760px 320px at 50% 100%,light-dark(rgb(56 189 248 / 8%),rgb(37 99 235 / 12%)),transparent 66%),light-dark(#f3f6fc,var(--dsw-alias-bg-base))}',
    '[data-conversation-content][data-content-phase="active"]:not(:has([data-evimed-general-home])) > [data-conversation-scroll]{background:transparent}',
    '[data-phase="active"] [data-conversation-tabs][role="tablist"],[data-content-phase="active"] [role="tablist"]:has(> [role="tab"]){grid-column:2;grid-row:1;order:2;justify-self:center;align-self:center;display:inline-flex;width:fit-content;flex:none;align-items:center;gap:2px;margin:0;padding:2px;border-radius:999px;border:1px solid light-dark(rgb(255 255 255 / 78%),rgb(255 255 255 / 10%));background:light-dark(rgb(255 255 255 / 52%),rgb(22 28 36 / 72%));box-shadow:0 2px 8px -3px light-dark(rgb(15 23 42 / 8%),transparent),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),transparent),inset 0 1px 0 light-dark(rgb(255 255 255 / 82%),rgb(255 255 255 / 8%));backdrop-filter:blur(14px) saturate(175%);-webkit-backdrop-filter:blur(14px) saturate(175%)}',
    '[data-phase="active"] [data-conversation-tabs][role="tablist"] [role="tab"],[data-content-phase="active"] [role="tablist"] [role="tab"]{display:inline-flex;align-items:center;justify-content:center;height:24px;min-height:24px;padding:0 13px;margin:0;border-radius:999px;font-size:12.5px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary);transition:background-color var(--dur-fast,120ms) var(--ease-standard,ease),color var(--dur-fast,120ms) var(--ease-standard,ease),box-shadow var(--dur-fast,120ms) var(--ease-standard,ease)}',
    '[data-phase="active"] [data-conversation-tabs][role="tablist"] [role="tab"]::after,[data-content-phase="active"] [role="tablist"] [role="tab"]::after{display:none;content:none}',
    '[data-phase="active"] [data-conversation-tabs][role="tablist"] [role="tab"]:not([aria-selected="true"]):hover,[data-content-phase="active"] [role="tablist"] [role="tab"]:not([aria-selected="true"]):hover{color:var(--dsw-alias-label-primary);background:light-dark(rgb(255 255 255 / 45%),rgb(255 255 255 / 6%))}',
    '[data-phase="active"] [data-conversation-tabs][role="tablist"] [role="tab"][aria-selected="true"],[data-content-phase="active"] [role="tablist"] [role="tab"][aria-selected="true"]{background:light-dark(#ffffff,rgb(42 54 78 / 88%));color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc);font-weight:600;box-shadow:0 1px 4px light-dark(rgb(15 23 42 / 10%),rgb(0 0 0 / 38%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 4%),rgb(255 255 255 / 10%))}',
    '[data-conversation-content] [data-conversation-composer-overlay]{width:min(calc(100% - 2 * (var(--dsh-composer-side-clearance,16px) + 16px)),var(--dsh-chat-content-width,920px));margin-inline:auto;box-sizing:border-box}',
    '[data-conversation-content] [data-conversation-composer-overlay]:has(> [role="toolbar"] [class$="_searchInput"]){margin-bottom:10px;border:1px solid light-dark(rgb(255 255 255 / 86%),rgb(255 255 255 / 10%));border-radius:16px;overflow:hidden;background:light-dark(rgb(255 255 255 / 72%),rgb(20 27 40 / 64%));box-shadow:0 12px 32px -14px light-dark(rgb(15 23 42 / 12%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 6%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 92%),rgb(255 255 255 / 10%));backdrop-filter:blur(18px) saturate(175%);-webkit-backdrop-filter:blur(18px) saturate(175%)}',
    // The run view uses the native conversation reading width and the same neutral surfaces.
    // The trajectory virtualizer owns its 30/20/9 px row geometry. Improve
    // legibility and semantic scanning inside those bounds without changing row height.
    `${trajectoryRow}:not([data-collapsed-summary]) [class$="_contentText"]{font-size:16px;line-height:22px;color:var(--dsw-alias-label-primary)}`,
    `${trajectoryRow}:not([data-collapsed-summary]):is([data-kind="system"],[data-kind="context"]) [class$="_contentText"]{color:var(--dsw-alias-label-tertiary)}`,
    `${trajectoryRow}:not([data-collapsed-summary]):is([data-kind="tool"],[data-kind="subtool"]) :is([class$="_contentText"],[class$="_resultPreview"],[class$="_toolCallNameTypeface"],[class$="_toolCallPayload"]){font-size:14px;line-height:20px;font-variant-numeric:tabular-nums}`,
    `${trajectoryRow}:not([data-collapsed-summary]):is([data-kind="tool"],[data-kind="subtool"]) [class$="_toolCallNameTypeface"]{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-weight:600;color:var(--dsw-alias-label-primary);margin-right:8px}`,
    `${trajectoryRow}:not([data-collapsed-summary]):is([data-kind="tool"],[data-kind="subtool"]) :is([class$="_toolCallPayload"],[class$="_resultPreview"]){font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;color:var(--dsw-alias-label-tertiary)}`,
    `${trajectoryRow}:not([data-collapsed-summary]) [class$="_kindTag"]{height:22px;padding-inline:9px;border-radius:999px;font-size:12px;line-height:16px;font-weight:600;letter-spacing:0}`,
    'table[data-scroll-ready] [class$="_turnLabel"]{font-size:10px;line-height:12px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-specific-brand-ink,var(--dsw-alias-state-business-primary))}',
    '[data-conversation-composer-overlay]:has(> [role="toolbar"] [class$="_searchInput"]) aside{border-left:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);box-sizing:border-box}',
    // The toolbar is outside the virtualized ledger. Its height remains a
    // shared native variable, so sticky offsets follow the larger controls.
    '[data-conversation-composer-overlay]:has(> [role="toolbar"] [class$="_searchInput"]){--dsh-trajectory-toolbar-height:44px}',
    '[data-conversation-composer-overlay] > [role="toolbar"]:has([class$="_searchInput"]){box-sizing:border-box;gap:8px;padding-inline:12px;background:var(--dsw-alias-bg-base);border-bottom:1px solid var(--dsw-alias-border-l1)}',
    '[data-conversation-composer-overlay] > [role="toolbar"]:has([class$="_searchInput"]) [class$="_actions"]{display:inline-flex;align-items:center;gap:2px}',
    '[data-conversation-composer-overlay] > [role="toolbar"]:has([class$="_searchInput"]) :is([class$="_toggle"],[class$="_action"]){height:32px;padding-inline:10px;border-radius:8px;font-size:14px;line-height:20px;color:var(--dsw-alias-label-secondary);transition:background-color var(--dur-fast,120ms) var(--ease-standard,ease),color var(--dur-fast,120ms) var(--ease-standard,ease)}',
    '[data-conversation-composer-overlay] > [role="toolbar"]:has([class$="_searchInput"]) :is([class$="_toggle"],[class$="_action"]):is([aria-pressed="true"],[data-active="true"],[data-state="on"]){background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-specific-brand-ink,var(--dsw-alias-label-primary));font-weight:600}',
    '[data-conversation-composer-overlay] > [role="toolbar"] [class$="_search"]{box-sizing:border-box;height:32px;flex-basis:200px;padding-inline:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);transition:border-color var(--dur-fast,120ms) var(--ease-standard,ease),box-shadow var(--dur-fast,120ms) var(--ease-standard,ease)}',
    '[data-conversation-composer-overlay] > [role="toolbar"] [class$="_search"]:focus-within{border-color:var(--dsw-specific-brand-ink,var(--dsw-alias-state-business-primary));box-shadow:0 0 0 3px var(--dsw-alias-state-business-tertiary,transparent)}',
    '[data-conversation-composer-overlay] > [role="toolbar"] [class$="_searchInput"]{font-size:14px;line-height:20px}',
    '[data-conversation-composer-overlay] [class$="_plot"]:has([data-timeline-span]){background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1)}',
    '[data-conversation-composer-overlay] [class$="_plot"]:has([data-timeline-span]) [class$="_labels"]{padding-inline:8px 10px;font-size:12px;line-height:12px;color:var(--dsw-alias-label-secondary);text-align:right}',
    '[data-conversation-composer-overlay] [data-timeline-span]{border-radius:var(--dsw-radius-xs,4px)}',
    '@media (max-width:767px){[data-conversation-composer-overlay] > [role="toolbar"] [class$="_search"]{flex-basis:120px;min-width:72px}}',
    '@media (prefers-reduced-motion:reduce){[data-conversation-composer-overlay] > [role="toolbar"] :is([class$="_toggle"],[class$="_action"],[class$="_search"]){transition:none}}',
    '@media (forced-colors:active){[data-conversation-composer-overlay] [data-selected="true"] > td{outline:1px solid Highlight;outline-offset:-1px}}',
    '[data-content-phase="active"] [data-composer-seat]{background:linear-gradient(to top,light-dark(#f3f6fc,var(--dsw-alias-bg-base,#0f1318)) 0px,light-dark(#f3f6fc,var(--dsw-alias-bg-base,#0f1318)) 18px,transparent 38px)!important;box-shadow:none!important;pointer-events:none}',
    '[data-content-phase="active"] [data-composer-seat] > *{pointer-events:auto}',
    // Keep the native transcript structure and scroll behavior, while unifying
    // reading rhythm, evidence tables, user bubbles, and the composer in Style C.
    '[data-chat-flow-kind=assistant-step] :is(h1,h2,h3,h4){color:var(--dsw-alias-label-primary);font-weight:600;line-height:1.4;letter-spacing:0}',
    '[data-chat-flow-kind=assistant-step] [class*="_tableScroll"],[data-chat-flow-kind=assistant-step] [class*="_tableScroll"].md-table-wide,[data-chat-flow-kind=assistant-step] [class*="_tableScroll"].md-table-wide:is(:hover,:focus-visible){box-sizing:border-box;width:100%;max-width:100%;margin:12px 0;padding:0;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 10%));border-radius:14px;background:light-dark(rgb(255 255 255 / 68%),rgb(20 27 40 / 60%));box-shadow:0 12px 30px -14px light-dark(rgb(15 23 42 / 12%),rgb(0 0 0 / 48%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 6%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 10%));backdrop-filter:blur(16px) saturate(180%);-webkit-backdrop-filter:blur(16px) saturate(180%)}',
    '[data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table{width:max-content;min-width:100%;max-width:none;margin:0;border:0;border-radius:0;background:transparent;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}',
    '[data-chat-flow-kind=assistant-step] [class*="_tableScroll"][class*="_tableFill"] table{width:100%}',
    '[data-chat-flow-kind=assistant-step] table:not([class*="_tableScroll"] table){font-variant-numeric:tabular-nums;border-collapse:separate;border-spacing:0;border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 10%));border-radius:14px;overflow:hidden;background:light-dark(rgb(255 255 255 / 68%),rgb(20 27 40 / 60%));box-shadow:0 12px 30px -14px light-dark(rgb(15 23 42 / 12%),rgb(0 0 0 / 48%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 6%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 10%));backdrop-filter:blur(16px) saturate(180%);-webkit-backdrop-filter:blur(16px) saturate(180%)}',
    '[data-chat-flow-kind=assistant-step] table :is(th,td),[data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th,td),[data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th:first-child,td:first-child,th:last-child,td:last-child){padding:11px 16px;vertical-align:top;line-height:1.55}',
    '[data-chat-flow-kind=assistant-step] [class*="_tableScroll"][class*="_tableFill"] table :is(th,td){min-width:0;max-width:none}',
    '@media (max-width:640px){[data-chat-flow-kind=assistant-step] table :is(th,td),[data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th,td),[data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th:first-child,td:first-child,th:last-child,td:last-child){padding:9px 12px}[data-chat-flow-kind=assistant-step] [class*="_tableScroll"]:not([class*="_tableFill"]) table :is(th,td){min-width:92px}}',
    '[data-chat-flow-kind=assistant-step] table th{background:light-dark(rgb(235 243 255 / 72%),rgb(30 41 59 / 56%));border-top:none;border-bottom:1px solid light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 9%));color:var(--dsw-alias-label-primary);font-weight:600;text-align:start}',
    '[data-chat-flow-kind=assistant-step] table td{border-top:none;border-bottom:1px solid light-dark(rgb(15 23 42 / 5%),rgb(255 255 255 / 6%))}',
    '[data-chat-flow-kind=assistant-step] table tbody tr:last-child td{border-bottom:none}',
    '[data-chat-flow-kind=assistant-step] table thead tr:first-child th:first-child{border-top-left-radius:13px}',
    '[data-chat-flow-kind=assistant-step] table thead tr:first-child th:last-child{border-top-right-radius:13px}',
    '[data-chat-flow-kind=assistant-step] table tbody tr:hover{background:light-dark(rgb(10 93 193 / 4%),rgb(255 255 255 / 5%))}',
    '[data-chat-flow-kind=assistant-step] [class*="_compact"] [class*="_tableScroll"]{margin:4px 0;border-radius:10px;backdrop-filter:none;-webkit-backdrop-filter:none;background:light-dark(rgb(255 255 255 / 48%),rgb(20 27 40 / 42%));box-shadow:none}',
    '[data-chat-flow-kind=assistant-step] [class*="_compact"] [class*="_tableScroll"] table :is(th,td),[data-chat-flow-kind=assistant-step] [class*="_compact"] [class*="_tableScroll"] table :is(th:first-child,td:first-child,th:last-child,td:last-child){padding:6px 10px;min-width:0;max-width:none;font:inherit}',
    '[data-chat-flow] [class$="_bubble"]{border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(125 211 252 / 20%));border-radius:20px;padding:11px 18px;background:linear-gradient(145deg,light-dark(rgb(224 238 255 / 84%),rgb(30 52 88 / 64%)) 0%,light-dark(rgb(238 246 255 / 68%),rgb(22 36 62 / 56%)) 52%,light-dark(rgb(218 234 255 / 80%),rgb(28 46 78 / 62%)) 100%);box-shadow:0 8px 24px -10px light-dark(rgb(10 93 193 / 15%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 14%),rgb(125 211 252 / 15%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 14%));backdrop-filter:blur(16px) saturate(185%);-webkit-backdrop-filter:blur(16px) saturate(185%);box-sizing:border-box}',
    '[class$="_toBottom"]{border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 14%));background:light-dark(rgb(255 255 255 / 72%),rgb(30 41 59 / 74%));box-shadow:0 8px 22px -6px light-dark(rgb(15 23 42 / 18%),rgb(0 0 0 / 55%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 14%));backdrop-filter:blur(16px) saturate(185%);-webkit-backdrop-filter:blur(16px) saturate(185%)}',
    '[data-turn-tail],[data-chat-flow-kind=turn-process]{font-variant-numeric:tabular-nums}',
    '[data-content-phase="active"] [data-composer-card]{border:1px solid light-dark(rgb(255 255 255 / 90%),rgb(255 255 255 / 14%));border-radius:24px;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 66%),rgb(42 54 78 / 56%)) 0%,light-dark(rgb(255 255 255 / 40%),rgb(20 27 40 / 50%)) 48%,light-dark(rgb(240 247 255 / 54%),rgb(28 38 58 / 60%)) 100%);box-shadow:0 18px 42px -14px light-dark(rgb(15 23 42 / 16%),rgb(0 0 0 / 62%)),0 4px 12px -4px light-dark(rgb(15 23 42 / 7%),rgb(0 0 0 / 32%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 18%)),inset 1px 0 0 light-dark(rgb(255 255 255 / 68%),rgb(255 255 255 / 10%)),inset 0 -1px 0 light-dark(rgb(148 163 184 / 16%),rgb(0 0 0 / 30%));backdrop-filter:blur(18px) saturate(195%) brightness(1.02);-webkit-backdrop-filter:blur(18px) saturate(195%) brightness(1.02);outline:1px solid transparent;outline-offset:0px;transition:outline-color var(--dur-fast,120ms) var(--ease-standard,ease),border-color var(--dur-fast,120ms) var(--ease-standard,ease),box-shadow var(--dur-fast,120ms) var(--ease-standard,ease)}',
    '[data-content-phase="active"] [data-composer-card] :is(textarea,[contenteditable="true"],[contenteditable="plaintext-only"]):focus-visible{outline:none!important}',
    '[data-content-phase="active"] [data-composer-card]:focus-within{border-color:light-dark(rgb(147 197 253 / 92%),rgb(125 211 252 / 44%));outline-color:light-dark(rgb(59 130 246 / 24%),rgb(125 211 252 / 28%));box-shadow:0 18px 42px -12px light-dark(rgb(37 99 235 / 18%),rgb(0 0 0 / 68%)),0 4px 12px -4px light-dark(rgb(15 23 42 / 7%),rgb(0 0 0 / 34%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 22%),rgb(125 211 252 / 28%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 20%))}',
    '[data-content-phase="active"] [data-composer-card] [class$="_primary"]{border-radius:999px;background:linear-gradient(145deg,var(--dsw-specific-brand-ink,#0a5dc1),var(--dsw-alias-button-info-fill,#2563eb));color:#ffffff;box-shadow:0 6px 16px -6px rgb(37 99 235 / 48%),inset 0 1px 0 rgb(255 255 255 / 34%)}',
    '[data-content-phase="active"] [data-composer-card] [class$="_add"]{border-radius:999px;border:1px solid light-dark(rgb(255 255 255 / 72%),rgb(255 255 255 / 10%));background:light-dark(rgb(255 255 255 / 58%),rgb(255 255 255 / 7%));box-shadow:0 1px 3px rgb(15 23 42 / 6%),inset 0 1px 0 light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 10%))}',
    '@media (max-width:767px){[data-chat-flow-kind=assistant-step] table :is(th,td){padding-block:8px}}',
    '@media (prefers-reduced-motion:reduce){[data-content-phase="active"] [data-composer-card]{transition:none}}',
    '@media (forced-colors:active){[data-content-phase="active"] [data-composer-card]:focus-within{outline:2px solid Highlight;outline-offset:2px}}',
    // Accessible names in both shipped languages, from the kernel's own
    // dictionaries (`workspace.add`).
    'button[aria-label="Add workspace"],button[aria-label="添加工作区"]{display:none !important}',
    // LoopX's goal bar writes its product name and the goal's internal id, literally and not through its dictionary. Only its progress, its
    // state and its button are for a reader. Found by structure and a suffix, like the rest of the bar's rules: the bundle's hash is not ours.
    '[data-slot="conversation.input.dock"] > [class$="_dock"] > section[aria-busy] [class$="_brand"],[data-slot="conversation.input.dock"] > [class$="_dock"] > section[aria-busy] [class$="_goalId"]{display:none !important}',
    // An empty preview badge keeps its pill without this rule.
    '[class$="_previewBadge"]:empty{display:none !important}',
    // The hero's workspace chip. The kernel renders the button itself, outside
    // any slot; only the picker it opens lives in `conversation.hero.workspace`,
    // which this body occupies with nothing. Left alone the chip is a button
    // labelled with the container's directory name that opens nothing — a dead
    // control on the first screen. Hidden by its accessible name
    // (`hero.chooseWorkspace`), and as a button: the composer's own editable
    // carries the same label while it waits for a workspace, and must stay.
    //
    // The whole row used to be hidden instead, which also hid the row's second
    // seat, `conversation.hero.agentPreset` — and that is why an occupant there
    // once "registered nothing and rendered nothing".
    'button[aria-label="选择工作区"],button[aria-label="Choose workspace"]{display:none !important}',
    // The composer's access-mode chip (「项目工作区」). A hosted deployment has
    // exactly one permission preset, so the chip opened a picker with one row
    // in it — a control that chooses nothing, beside the one input box the
    // conversation page should be (2026-09-22). Hidden by its accessible name
    // (`permission.trigger`, 「访问模式，当前：…」) in both shipped languages;
    // the preset itself is enforced by the profile and the method ban, not by
    // this chip.
    'button[aria-label^="访问模式"],button[aria-label^="Access mode"]{display:none !important}',
    // The composer's paperclip is the kernel's own and stays: a file attached to
    // a message goes to the project's attachment store through the frame's
    // upload carrier (`__DSH_FILE_UPLOAD__`, runtimeUiTransport.mjs). It was
    // hidden here until 2026-09-22, when uploads were refused on this surface.

    // Above a turn's presented files the kernel says, in grey, that the host has no desktop to open them in (`presented.unavailable`,
    // 「此主机没有可用的桌面，无法使用外部程序打开文件或文件夹；文件仍可在侧边栏预览」) whenever it has none — a hosted runtime never has one.
    // It is a statement about the machine, written for an operator, and it sat under every file card of every conversation (seen
    // 2026-10-17, r19-acceptb). Only the `span`: the failure of the presented-files host is a `div` with a retry button and stays.
    'span[class$="_hostStatus"]{display:none !important}',
    // Operators retain native statistics by the owner's 2026-09-29 decision.
    // This changes presentation only; the proxy still owns session authorization.
    // Until 0.2.0 one `div[data-composer-stats]` held the pills; 0.2.1 makes each
    // pill an entry of `conversation.composer.dock` (`activity`: turns, steps,
    // tok/s; `usage`: tokens and cache hits), a `span[data-composer-stat=<id>]`
    // apiece, and the old rule hid nothing (seen in the 2026-10-17 walk).
    operator ? '' : '[data-composer-stats],[data-composer-stat]{display:none !important}',
    // The context ring beside the statistics is the same kind of number — how
    // full the model's window is — and goes with them (2026-09-29's ruling that
    // session statistics are an operator's, extended in E-17; the owner may
    // object and it comes back). The kernel renders it outside any slot, in
    // the dock row under the card: a `span` holding one button that opens a
    // dialog and is named by the locale key `context.aria` — 「上下文已用 20%」
    // in `zh` (which this pack falls back to), 「20% of context used」 in `en`.
    // Hidden by that name, and as the whole wrapper so the row keeps no gap.
    // 0.2.1 renders the dock's entries inside the slot's own outlet (`div[data-slot]`), so the ring is no longer the
    // dock's direct child; it is found anywhere under the dock (`data-composer-dock`, the kernel's own marker).
    operator ? '' : '[class$="_dock"] > span:has(> button[aria-haspopup="dialog"][aria-label^="上下文已用"]),[class$="_dock"] > span:has(> button[aria-haspopup="dialog"][aria-label$="of context used"]),[data-composer-dock] span:has(> button[aria-haspopup="dialog"][aria-label^="上下文已用"]),[data-composer-dock] span:has(> button[aria-haspopup="dialog"][aria-label$="of context used"]){display:none !important}',
    // The room under the composer. The kernel leaves 4 px between the card's
    // row of controls and the window's edge (`.root{padding:0 16px 4px}`), and
    // nothing of the shell's adds any: with the statistics, the ring and the
    // tool chip all in the row under the card, the lowest control sat about
    // 4 px from the bottom (R12 walk, owner 2026-10-08: 「一点没有底部的空白」).
    // The chip is in the toolbar now; this keeps at least 16 px — or the
    // device's bottom inset when that is larger — under the card for the
    // composer of a conversation (the one that has a dock row under its card;
    // the blank conversation's hero composer is centred and needs none).
    // `env()` is the browser's own and is zero in a frame that is not given an
    // inset, so the shell gives the frame's container the inset itself.
    '[class$="_root"]:not([class*="_hero"]):has(> [class$="_card"] ~ [class$="_dock"]){padding-bottom:max(16px,env(safe-area-inset-bottom)) !important}',
    // A module's blank conversation stands beside the page that says what comes next: no greeting, and the composer where it will stay, at
    // the bottom, and not centred to move there on the first message (2026-11-01, the module workspace).
    '[class*="_composerStack"]:has([data-evimed-module-hero]) [class$="_headline"]{display:none !important}',
    '[class$="_scrollBody"]:has([data-evimed-module-hero]){justify-content:flex-end !important;padding-bottom:16px !important}',
    // Only the native blank-session hero carries our brand slot. A transcript has no such mark; module heroes keep their
    // page's canvas. Token-derived decoration leaves the native input, its centring and its menus in their existing flow.
    '[data-evimed-home-brand]{display:flex;flex-direction:column;align-items:center;gap:14px;flex:none}',
    '[data-evimed-home-brand-tile]{display:flex;align-items:center;justify-content:center;width:72px;height:72px;border-radius:24px;background:var(--evimed-category-research-soft,var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1)));border:1px solid var(--dsw-alias-border-l1);box-shadow:none}',
    '[data-evimed-home-wordmark]{font:600 14px/20px var(--dsw-font-family,sans-serif);color:var(--dsw-specific-brand-ink,var(--dsw-alias-label-primary));white-space:nowrap}',
    '[class$="_scrollBody"]:has([data-evimed-home-brand]):not(:has([data-evimed-module-hero])){background:var(--dsw-alias-bg-base)}',
    '[data-evimed-home-greeting]{display:none}',
    `${homeSurface}{${palette};background:radial-gradient(880px 340px at 14% 0%,light-dark(rgb(10 93 193 / 7%),rgb(59 130 246 / 14%)),transparent 60%),radial-gradient(760px 320px at 88% 14%,light-dark(rgb(59 130 246 / 6%),rgb(99 102 241 / 12%)),transparent 60%),light-dark(#f3f6fc,var(--evimed-home-canvas))}`,
    `[data-phase="hero"]:has([data-evimed-general-home]) header[data-window-drag]{position:absolute;inset:0 0 auto;z-index:3;padding:8px 10px;pointer-events:none}`,
    `[data-phase="hero"]:has([data-evimed-general-home]) header[data-window-drag] :is(button,a){pointer-events:auto}`,
    `${page} > [data-conversation-scroll]{justify-content:flex-start!important;background:radial-gradient(880px 340px at 14% 0%,light-dark(rgb(10 93 193 / 7%),rgb(59 130 246 / 14%)),transparent 60%),radial-gradient(760px 320px at 88% 14%,light-dark(rgb(59 130 246 / 6%),rgb(99 102 241 / 12%)),transparent 60%),light-dark(#f3f6fc,var(--evimed-home-canvas))!important;scrollbar-gutter:auto;margin:0;padding-top:max(72px,calc(50dvh - 118px));box-sizing:border-box}`,
    `${home}{width:min(770px,calc(100% - 32px));align-self:center;gap:0;padding:0 0 24px;reading-flow:flex-visual}`,
    `${home} > div:has(> [class$="_stack"]){height:auto;padding:0;margin:0 0 28px}`,
    `${home} [class$="_stack"]{gap:0}`,
    `${home} [class$="_headline"]{margin:0;gap:0;font:600 24px/32px var(--dsw-font-family,sans-serif);letter-spacing:-0.01em;text-align:center;color:var(--evimed-home-ink)}`,
    `${home} :is([class$="_titleGroup"],[data-evimed-home-brand-tile],[data-evimed-home-wordmark]){display:none}`,
    `${home} [class$="_fishHitbox"],${home} [data-evimed-home-brand]{min-width:0;max-width:100%}`,
    `${home} [data-evimed-home-greeting]{display:block;overflow-wrap:anywhere;text-wrap:balance}`,
    `${home} [class$="_heroWorkspaceRow"]{order:1;position:relative;z-index:1;display:flex;flex-direction:column;margin:18px 0 0;padding:0;gap:0}`,
    `${home} [class$="_heroOptions"]{margin:0;align-self:flex-end}`,
    `${home} [class$="_hero"]{width:100%;box-sizing:border-box;padding:0}`,
    `${card}{position:relative;z-index:4;display:grid;grid-template-columns:auto auto minmax(0,1fr) auto;align-items:center;column-gap:4px;row-gap:0;padding:16px 14px 10px 16px;min-height:108px;max-width:none;border:1px solid light-dark(rgb(255 255 255 / 84%),rgb(255 255 255 / 12%));border-radius:24px;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 72%),rgb(42 54 78 / 50%)) 0%,light-dark(rgb(255 255 255 / 46%),rgb(20 27 40 / 46%)) 48%,light-dark(rgb(240 247 255 / 60%),rgb(28 38 58 / 54%)) 100%);box-shadow:0 12px 32px -14px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 14%));backdrop-filter:blur(18px) saturate(180%);-webkit-backdrop-filter:blur(18px) saturate(180%);transition:border-color 140ms ease,box-shadow 140ms ease,background 140ms ease}`,
    `${card}:hover{background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 84%),rgb(52 68 96 / 62%)) 0%,light-dark(rgb(255 255 255 / 60%),rgb(26 35 52 / 58%)) 48%,light-dark(rgb(242 248 255 / 72%),rgb(36 48 72 / 66%)) 100%)}`,
    `${card} [class$="_row"]{display:contents}`,
    `${home} [data-composer-dock]{padding-top:0}`,
    `${card} [class$="_tools"]:not([hidden]){display:contents}`,
    `${card} [class$="_tools"] > :is([class$="_add"],:has([class$="_add"])){grid-area:4/1;align-self:center}`,
    `${card} [data-slot="conversation.input.left"]{grid-area:4/2;display:flex!important;align-items:center;align-self:center;gap:4px;min-width:0}`,
    `${card} [class$="_modes"]{grid-area:4/3;align-self:center;justify-self:start;min-width:0}`,
    // Two-row home composer: the editor spans the full width on row 3 above the
    // bottom toolbar on row 4, bounded in height so long drafts scroll internally.
    `${card} > [data-input-scroll]{grid-column:1/-1;grid-row:3;margin:0 0 10px;min-width:0;max-height:min(144px,30dvh);overflow-y:auto;overscroll-behavior:contain}`,
    `${card} [class*="_trailing"]{grid-area:4/4;align-self:center;justify-self:end;display:flex;align-items:center;gap:6px;margin:0}`,
    `${card} > [class$="_accessory"]{grid-column:1/-1;grid-row:1}`,
    `${card} > [data-slot="conversation.input.attachments"]{display:flex!important;flex-direction:column;min-width:0;grid-column:1/-1;grid-row:2}`,
    `${card} > [data-slot="conversation.input.attachments"]:not(:empty){margin-bottom:6px}`,
    `${card} [contenteditable][role="textbox"],${card} [class$="_input"]{min-height:44px;line-height:24px;font-size:16px;padding:2px 4px}`,
    `${card} [class$="_placeholder"]{inset:2px 4px;line-height:24px;font-size:16px;color:var(--evimed-home-muted)}`,
    `${card} [class$="_add"]{background:transparent;color:var(--evimed-home-muted);width:32px;height:32px;border-radius:999px;transition:background 140ms ease,color 140ms ease}`,
    `${card} [data-slot="conversation.input.left"] .evimed-composer-upload{justify-content:center;width:32px;height:32px;border-radius:999px;color:var(--evimed-home-muted);transition:background 140ms ease,color 140ms ease}`,
    `${card} [data-slot="conversation.input.left"] .evimed-composer-upload:hover:not(:disabled){background:light-dark(rgb(15 23 42 / 5.5%),rgb(255 255 255 / 8%));color:var(--evimed-home-ink)}`,
    // Keep the researcher's thinking-intensity label (高/中/低) visible beside the send button on the two-row home toolbar.
    `${card} [data-slot="conversation.input.model"]{--dsh-composer-model-icon-display:block;--dsh-composer-model-text-display:block}`,
    `[data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"]{height:32px!important;padding:0 10px!important;gap:5px!important;border-radius:999px!important;color:var(--evimed-home-muted,var(--dsw-alias-label-secondary))!important;font-size:13px!important;line-height:20px!important;white-space:nowrap!important;transition:background 140ms ease,color 140ms ease!important}`,
    `[data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"]:hover:not(:disabled),[data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"][aria-expanded="true"]{background:light-dark(rgb(15 23 42 / 5.5%),rgb(255 255 255 / 8%))!important;color:var(--evimed-home-ink,var(--dsw-alias-label-primary))!important}`,
    `[data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"] > svg:first-child{color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)!important;flex:none!important}`,
    `[data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"] > span:nth-of-type(2){margin-left:-5px!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)!important;font-weight:600!important;flex-shrink:0!important}`,
    `[data-composer-card] [data-slot="conversation.input.model"] > div > div:has(> [role="menu"]){min-width:144px!important;padding:6px!important;border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(255 255 255 / 14%))!important;border-radius:14px!important;background:linear-gradient(155deg,light-dark(rgb(255 255 255 / 86%),rgb(34 45 66 / 86%)) 0%,light-dark(rgb(246 250 255 / 78%),rgb(20 27 40 / 82%)) 100%)!important;box-shadow:0 18px 40px -10px light-dark(rgb(15 23 42 / 18%),rgb(0 0 0 / 68%)),0 4px 12px -2px light-dark(rgb(15 23 42 / 6%),rgb(0 0 0 / 32%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(22px) saturate(190%)!important;-webkit-backdrop-filter:blur(22px) saturate(190%)!important}`,
    `${card} [data-slot="conversation.input.model"] > div > div:has(> [role="menu"]){top:calc(100% + 10px)!important;bottom:auto!important}`,
    `[data-composer-card] [data-slot="conversation.input.model"] [role="menuitemradio"]{border-radius:9px!important;padding:6px 10px!important;font-size:13px!important;transition:background 120ms ease,color 120ms ease!important}`,
    `[data-composer-card] [data-slot="conversation.input.model"] [role="menuitemradio"][aria-checked="true"]{background:light-dark(rgb(10 93 193 / 8%),rgb(125 211 252 / 14%))!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)!important;font-weight:600!important}`,
    `${card} [class$="_primary"]{width:36px;height:36px;border-radius:999px;transform:none;background:var(--dsw-specific-brand-ink,#0a5dc1);color:#ffffff;box-shadow:none}`,
    `${card} [class$="_add"]:hover:not(:disabled){background:light-dark(rgb(15 23 42 / 5.5%),rgb(255 255 255 / 8%));color:var(--evimed-home-ink)}`,
    `${card} [class$="_primary"]:hover:not(:disabled){opacity:0.9}`,
    `${home} [data-evimed-blank-examples]{width:100%;display:flex;flex-wrap:wrap;justify-content:center;gap:10px}`,
    `${home} [data-evimed-blank-examples] > button{display:inline-flex;align-items:center;gap:8px;min-height:38px;padding:7px 15px;border:1px solid light-dark(rgb(255 255 255 / 86%),rgb(255 255 255 / 12%));border-radius:999px;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 72%),rgb(42 54 78 / 50%)) 0%,light-dark(rgb(255 255 255 / 46%),rgb(20 27 40 / 44%)) 50%,light-dark(rgb(240 247 255 / 58%),rgb(28 38 58 / 54%)) 100%);color:var(--evimed-home-muted);font:400 13.5px/20px var(--dsw-font-family,sans-serif);text-align:start;white-space:nowrap;cursor:pointer;box-shadow:0 6px 18px -8px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 95%),rgb(255 255 255 / 14%));backdrop-filter:blur(16px) saturate(185%);-webkit-backdrop-filter:blur(16px) saturate(185%);transition:background 140ms ease,border-color 140ms ease,color 140ms ease,box-shadow 140ms ease}`,
    `${home} [data-evimed-blank-examples] > button:is(:hover,:focus-visible){border-color:light-dark(rgb(147 197 253 / 88%),rgb(125 211 252 / 36%));background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 88%),rgb(52 68 96 / 64%)) 0%,light-dark(rgb(255 255 255 / 66%),rgb(26 35 52 / 58%)) 50%,light-dark(rgb(242 248 255 / 78%),rgb(36 48 72 / 68%)) 100%);color:var(--evimed-home-ink);box-shadow:0 8px 22px -8px light-dark(rgb(37 99 235 / 16%),rgb(0 0 0 / 58%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 14%),rgb(125 211 252 / 22%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 18%))}`,
    `${home} [data-evimed-blank-examples] > button:focus-visible{outline:2px solid var(--dsw-specific-brand-ink,#0a5dc1);outline-offset:2px}`,
    `${home} [data-evimed-blank-examples] svg{flex:none}`,
    `${home} [data-evimed-hero-tools][data-evimed-general-home]{margin:0!important;gap:10px!important}`,
    `${home} [data-evimed-hero-tools][data-evimed-general-home]:empty{display:none}`,
    `${home} [data-evimed-hero-tools][data-evimed-general-home] [data-evimed-tool-starters] > button{min-height:38px!important;height:auto!important;max-width:100%!important;padding:7px 15px!important;border:1px solid light-dark(rgb(255 255 255 / 86%),rgb(255 255 255 / 12%))!important;border-radius:999px!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 72%),rgb(42 54 78 / 50%)) 0%,light-dark(rgb(255 255 255 / 46%),rgb(20 27 40 / 44%)) 50%,light-dark(rgb(240 247 255 / 58%),rgb(28 38 58 / 54%)) 100%)!important;color:var(--evimed-home-muted)!important;font:400 13.5px/20px var(--dsw-font-family,sans-serif)!important;box-shadow:0 6px 18px -8px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 95%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(16px) saturate(185%)!important;-webkit-backdrop-filter:blur(16px) saturate(185%)!important;transition:background 140ms ease,border-color 140ms ease,color 140ms ease,box-shadow 140ms ease}`,
    `${home} [data-evimed-hero-tools][data-evimed-general-home] [data-evimed-tool-starters] > button:is(:hover,:focus-visible){border-color:light-dark(rgb(147 197 253 / 88%),rgb(125 211 252 / 36%))!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 88%),rgb(52 68 96 / 64%)) 0%,light-dark(rgb(255 255 255 / 66%),rgb(26 35 52 / 58%)) 50%,light-dark(rgb(242 248 255 / 78%),rgb(36 48 72 / 68%)) 100%)!important;color:var(--evimed-home-ink)!important;box-shadow:0 8px 22px -8px light-dark(rgb(37 99 235 / 16%),rgb(0 0 0 / 58%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 14%),rgb(125 211 252 / 22%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 18%))!important}`,
    `${home} [data-evimed-hero-tools][data-evimed-general-home] [data-evimed-tool-starters] > button:focus-visible{outline:2px solid var(--dsw-specific-brand-ink,#0a5dc1)!important;outline-offset:2px!important}`,
    // Selected research workflow chip: frosted Liquid Glass pill in both home and active composer toolbars.
    `[data-composer-card] [data-evimed-tool-chip]{height:30px!important;line-height:28px!important;padding:0 5px 0 11px!important;gap:4px!important;border-radius:999px!important;font-size:13px!important;font-weight:600!important;border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(125 211 252 / 34%))!important;background:linear-gradient(148deg,light-dark(rgb(224 239 255 / 78%),rgb(37 78 138 / 58%)) 0%,light-dark(rgb(244 249 255 / 60%),rgb(24 44 78 / 52%)) 52%,light-dark(rgb(218 235 255 / 74%),rgb(30 64 120 / 60%)) 100%)!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)!important;box-shadow:0 4px 14px -5px light-dark(rgb(10 93 193 / 22%),rgb(0 0 0 / 56%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 18%),rgb(125 211 252 / 24%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 22%)),inset 0 -1px 0 light-dark(rgb(37 99 235 / 10%),rgb(0 0 0 / 26%))!important;backdrop-filter:blur(14px) saturate(185%)!important;-webkit-backdrop-filter:blur(14px) saturate(185%)!important;transition:background 140ms ease,border-color 140ms ease,box-shadow 140ms ease}`,
    `[data-composer-card] [data-evimed-tool-chip]:hover{border-color:light-dark(rgb(147 197 253 / 92%),rgb(125 211 252 / 48%))!important;background:linear-gradient(148deg,light-dark(rgb(216 235 255 / 88%),rgb(42 88 156 / 68%)) 0%,light-dark(rgb(240 247 255 / 72%),rgb(28 52 92 / 62%)) 52%,light-dark(rgb(210 231 255 / 84%),rgb(36 74 136 / 70%)) 100%)!important}`,
    `[data-composer-card] [data-evimed-tool-chip] > button[data-evimed-chip-clear]{display:inline-flex!important;align-items:center!important;justify-content:center!important;width:20px!important;height:20px!important;padding:0!important;border-radius:999px!important;color:inherit!important;opacity:.72!important;transition:background-color 120ms ease,opacity 120ms ease}`,
    `[data-composer-card] [data-evimed-tool-chip] > button[data-evimed-chip-clear]:hover{background:light-dark(rgb(10 93 193 / 12%),rgb(125 211 252 / 20%))!important;opacity:1!important}`,
    // Pending binding notice floats out of layout flow and reveals only if a request stalls past 450 ms.
    `@keyframes evimed-pending-reveal{from{opacity:0;pointer-events:none}to{opacity:1;pointer-events:auto}}`,
    `[data-evimed-pending-tool]{position:fixed!important;top:16px!important;left:50%!important;transform:translateX(-50%)!important;z-index:1050!important;display:inline-flex!important;align-items:center!important;margin:0!important;padding:6px 14px!important;border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 12%))!important;border-radius:999px!important;background:light-dark(rgb(255 255 255 / 82%),rgb(22 30 44 / 84%))!important;box-shadow:0 10px 26px -10px light-dark(rgb(15 23 42 / 18%),rgb(0 0 0 / 60%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(18px) saturate(185%)!important;-webkit-backdrop-filter:blur(18px) saturate(185%)!important;opacity:0;pointer-events:none;animation:evimed-pending-reveal 180ms ease 450ms forwards}`,
    `[data-evimed-workflow-picker]{position:relative;display:inline-flex;align-items:center;flex:0 0 auto}`,
    `[data-evimed-workflow-trigger]{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 10px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--evimed-home-muted,var(--dsw-alias-label-secondary));font:400 13.5px/20px var(--dsw-font-family,sans-serif);white-space:nowrap;cursor:pointer;transition:background 140ms ease,border-color 140ms ease,color 140ms ease,box-shadow 140ms ease}`,
    `[data-evimed-workflow-trigger] > svg:first-child{flex:none;opacity:.85}`,
    `[data-evimed-workflow-trigger] > svg:last-child{flex:none;opacity:.55;transition:transform 160ms ease,opacity 140ms ease}`,
    `[data-evimed-workflow-trigger]:not(:disabled):is(:hover,:focus-visible){background:light-dark(rgb(15 23 42 / 5.5%),rgb(255 255 255 / 8%));color:var(--evimed-home-ink,var(--dsw-alias-label-primary))}`,
    `[data-evimed-workflow-trigger]:not(:disabled)[data-open]{border-color:light-dark(rgb(255 255 255 / 88%),rgb(125 211 252 / 28%));background:linear-gradient(148deg,light-dark(rgb(224 239 255 / 72%),rgb(37 78 138 / 50%)) 0%,light-dark(rgb(242 248 255 / 56%),rgb(24 44 78 / 46%)) 100%);color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd);box-shadow:0 4px 12px -6px light-dark(rgb(10 93 193 / 18%),rgb(0 0 0 / 48%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 18%))}`,
    `[data-evimed-workflow-trigger]:not(:disabled)[data-open] > svg{opacity:1}`,
    `[data-evimed-workflow-trigger]:disabled{opacity:.5;cursor:wait}`,
    `[data-evimed-home-workflows]{position:absolute;left:0;z-index:50;box-sizing:border-box;width:min(680px,calc(100vw - 24px));overflow-y:auto;padding:10px 12px 8px;border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(255 255 255 / 14%));border-radius:18px;background:linear-gradient(155deg,light-dark(rgb(255 255 255 / 84%),rgb(34 45 66 / 84%)) 0%,light-dark(rgb(246 250 255 / 74%),rgb(20 27 40 / 78%)) 52%,light-dark(rgb(238 246 255 / 80%),rgb(26 36 56 / 84%)) 100%);box-shadow:0 22px 48px -12px light-dark(rgb(15 23 42 / 20%),rgb(0 0 0 / 72%)),0 4px 14px -2px light-dark(rgb(15 23 42 / 7%),rgb(0 0 0 / 38%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 16%));backdrop-filter:blur(24px) saturate(195%);-webkit-backdrop-filter:blur(24px) saturate(195%)}`,
    `[data-evimed-home-workflows]:not([data-portal]){max-height:min(440px,calc(100dvh - 120px))}`,
    `[data-evimed-home-workflows][data-portal]{position:fixed!important;z-index:1100!important;margin:0!important}`,
    `[data-evimed-home-workflows]:not([data-portal])[data-placement="below"]{top:calc(100% + 10px)}`,
    `[data-evimed-home-workflows]:not([data-portal])[data-placement="above"]{bottom:calc(100% + 10px)}`,
    `[data-evimed-workflow-groups]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:12px;row-gap:8px}`,
    `[data-evimed-workflow-group]:nth-child(n+3){padding-top:8px;border-top:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))}`,
    `[data-evimed-workflow-group]:nth-child(even){padding-left:12px;border-left:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))}`,
    `[data-evimed-workflow-group-label]{display:flex;align-items:center;gap:6px;padding:2px 8px 4px;font:600 11.5px/16px var(--dsw-font-family,sans-serif);color:var(--dsw-alias-label-secondary);letter-spacing:0.01em}`,
    `[data-evimed-workflow-dot]{width:6px;height:6px;border-radius:999px;flex:none;background:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)}`,
    `[data-evimed-workflow-dot="pharma"]{background:light-dark(#19786f,#82c8bc)}`,
    `[data-evimed-workflow-dot="design"]{background:light-dark(#7356b7,#bca5eb)}`,
    `[data-evimed-workflow-dot="writing"]{background:light-dark(#9a602d,#e1b184)}`,
    `[data-evimed-workflow-grid]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px}`,
    `[data-evimed-workflow-grid] > button{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:1px;min-width:0;min-height:38px;box-sizing:border-box;padding:5px 8px;border:0;border-radius:10px;background:transparent;color:var(--dsw-alias-label-primary);font:600 13px/18px var(--dsw-font-family,sans-serif);text-align:start;cursor:pointer;transition:background 120ms ease,color 120ms ease}`,
    `[data-evimed-workflow-grid] > button:not(:disabled):is(:hover,:focus-visible){background:light-dark(rgb(10 93 193 / 8%),rgb(125 211 252 / 14%));color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)}`,
    `[data-evimed-workflow-grid] > button:disabled{opacity:.55;cursor:wait}`,
    `[data-evimed-workflow-title]{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
    `[data-evimed-workflow-desc]{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:400 11.5px/15px var(--dsw-font-family,sans-serif);color:var(--dsw-alias-label-secondary)}`,
    `[data-evimed-workflow-footer]{margin-top:8px;padding:6px 8px 1px;border-top:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%));font:400 11.5px/16px var(--dsw-font-family,sans-serif);color:var(--dsw-alias-label-secondary)}`,
    `:is([data-evimed-workflow-trigger],[data-evimed-workflow-grid] > button):focus-visible{outline:2px solid var(--dsw-specific-brand-ink,#0a5dc1);outline-offset:2px}`,
    `@media (prefers-contrast:more){${homeSurface}{--evimed-home-muted:var(--evimed-home-ink);--evimed-home-edge:var(--dsw-alias-border-l4)}}`,
    `@media (prefers-reduced-motion:reduce){${card},${home} [data-evimed-blank-examples] > button,[data-evimed-workflow-trigger],[data-evimed-workflow-trigger] > svg:last-child,[data-evimed-workflow-grid] > button{transition:none}}`,
    `@media (max-width:640px){[data-evimed-workflow-groups]{grid-template-columns:minmax(0,1fr);row-gap:6px}[data-evimed-workflow-group]:nth-child(even){padding-left:0;border-left:0}[data-evimed-workflow-group] + [data-evimed-workflow-group]{padding-top:6px;border-top:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))}}`,
    `@media (max-width:540px){${home}{width:calc(100% - 24px)}${home} [class$="_headline"]{font-size:22px}${card}{padding:12px 12px 10px 14px}${card} [class$="_tools"],${card} [class$="_trailing"],${card} [class$="_standardControls"]{gap:4px}[data-evimed-workflow-trigger]{padding:0 8px;gap:5px;font-size:13px}${card} [data-slot="conversation.input.model"]{--dsh-composer-model-icon-display:none;--dsh-composer-model-text-display:block}[data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"]{padding:0 8px!important;font-size:12.5px!important}}`,
    `@media (max-width:420px){[data-evimed-workflow-grid]{grid-template-columns:minmax(0,1fr)}}`,
    // A finished turn's footer (`data-turn-tail`) keeps copy, branch and its
    // time. Its usage pill (「用量 860K tok」) and duration pill (「用时 …」,
    // with tok/s and TTFT behind it) are the footer's only dialog triggers,
    // each in a wrapper of its own.
    operator ? '' : '[data-turn-tail] span:has(> button[aria-haspopup="dialog"]){display:none !important}',
    // A tool row that renders nothing — the delivery gate's own calls, which
    // the 运行 view still lists — leaves its call row holding one empty
    // outlet; the flow item goes too, so the transcript keeps no gap for it.
    // Every outlet the renderer draws is a `display:contents` anchor
    // (`div[data-slot]`), which is why the path names two of them; all of it is
    // data attributes the chat and the tool tree document.
    '[data-chat-flow-kind="tool-call"]:has(> [data-slot="conversation.chat.node"] > [data-chat-call-id] > [data-slot="tool.call.toolview"]:only-child:empty){display:none !important}',
    // The same for the rows a researcher's transcript draws nothing for (the
    // system prompt, the context the platform injected, a record no renderer
    // knows: `runtimeUiTranscript.mjs`). Their flow item holds the chat-node
    // outlet anchor even when the occupant returns null, so the chat's own
    // `:empty` rule no longer finds it empty and it kept its place in the flow
    // gap — a blank band for every record of the kernel's own bookkeeping,
    // thirty in one conversation (2026-10-04). An operator's rows are drawn, so
    // their anchor is not empty and nothing here touches them.
    ':is([data-chat-flow-kind="unknown"],[data-chat-flow-kind="system-prompt"],[data-chat-flow-kind="context"]):has(> [data-slot="conversation.chat.node"]:empty){display:none !important}',

    // The left column, which `sidebar` occupies with nothing.
    //
    // Occupying the slot replaces the column's CONTENT; the frame still sizes
    // the column from its own store, so on its own that leaves 280 px of empty
    // gutter between the product's navigation and the conversation (measured
    // on the deployed build, 2026-09-15).
    //
    // Removing the column from flow shifts the remaining items up a track —
    // the conversation landed in the 280 px sidebar track and the right column
    // took the 1fr one, also measured — so each is pinned to the track it
    // belongs in and the conversation spans the two on the left.
    //
    // The two resize handles carry one class and are told apart by position:
    // the frame's children are the three columns, the overlay layer, then the
    // handles, so the sidebar's handle is the one directly after the overlay
    // layer and the right panel's is the one after that. With the panel closed
    // there is only ONE handle in the DOM, and an nth-of-type rule would have
    // hidden the overlay layer instead.
    '[class$="_sidebarCol"]{display:none !important}',
    '[class$="_centerCol"]{grid-column:1 / 3 !important}',
    '[class$="_rightbarCol"]{grid-column:3 !important;border-left:1px solid light-dark(rgb(15 23 42 / 7%),var(--dsw-alias-border-l1));background:light-dark(rgb(255 255 255 / 72%),var(--dsw-alias-bg-layer-1));backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px)}',
    '[class$="_overlayLayer"] + [class$="_handle"]{display:none !important}',
    // The conversation never scrolls sideways.
    //
    // Measured at 1440 px with the right panel opening (2026-09-18 walk,
    // screenshot 14): everything inside the conversation's scroll body —
    // messages and composer alike — shifted about 224 px left and was cut at
    // the frame's edge, while the header above it stayed put. That is a
    // horizontal scroll offset on the scroll body, which exists only while
    // something inside overflows it sideways: the transcript's own column is
    // `width:100%` under a max width, but a wide block's bleed is computed
    // from a container width that lags a squeeze reflow by a frame. Clipping
    // at the transcript's own padding box keeps every intended bleed (it is
    // bounded by that box by construction) and removes the offset's cause;
    // the scroll body itself is held to vertical scrolling. `clip` and not
    // `hidden` on the transcript, because `clip` creates no scroll container
    // and so leaves the sticky turn rail and "to bottom" button attached to the
    // real one.
    '[data-conversation-scroll]{overflow-x:hidden !important}',
    '[class$="_scroll"]:has(> [data-chat-flow]){overflow-x:clip !important}',
    // The conversation and run views share one reading width, including when
    // switching tabs removes the chat flow from the DOM. The kernel lets a reader widen it by dragging two invisible
    // handles beside the composer (`--dsh-chat-user-width`, kept in local
    // storage), and on 2026-09-22 the owner's composer spanned a 2520 px
    // screen edge to edge (「首页进去的输入框那么宽」) — a drag nobody meant.
    // Pinned on the element that defines the variable, found by the data
    // attribute the kernel puts there (`data-conversation-content`), not by a
    // CSS-module hash. The hash was how this rule was written until 0.1.7, and
    // it failed silently there: the class `wSkVaW_root` survived, but the
    // variable moved to its child (`_body`), so the pin set a value every
    // descendant was already shadowing. The embedded conversation body carries
    // the same attribute with its own narrower formula, and keeps it.
    '[data-conversation-content]:not([class*="_embeddedBody"]){--dsh-chat-content-width:clamp(740px,calc(var(--dsh-conversation-column-width,0px) * .76),1160px) !important}',

    // Three surfaces that belong to bundles installed beside the kernel, drawn in this page and not shaped by any slot or
    // locale key (R19.2, found by the integrated acceptance of 2026-10-17 on a real frame at 390 px). The bundles are pinned
    // and digest-checked, so what they draw is what these rules were read against; a changed class costs the rule, and the
    // surface comes back as the bundle drew it.
    //
    // The Mermaid cards' toolbars (their own plain class names): a flex row of labels that may break anywhere, so at 390 px
    // 「代码」, 「图形」, 「全屏」 and 「flowchart」 each read on two lines. A label is one line; the row wraps as a whole when the
    // frame is too narrow, and below 480 px the buttons give up four pixels of padding a side, which is what lets the four
    // buttons and the diagram's name stay on one row at 390. The full-screen viewer's bar is the same row.
    '.dsh-mmd-badge,.dsh-mmd-btn,.dsh-mmd-viewer-title{white-space:nowrap}',
    '.dsh-mmd-bar,.dsh-mmd-viewer-bar{flex-wrap:wrap;row-gap:4px}',
    '@media (max-width:480px){.dsh-mmd-bar,.dsh-mmd-viewer-bar,.dsh-mmd-action-slot{gap:4px}.dsh-mmd-bar .dsh-mmd-btn,.dsh-mmd-viewer-bar .dsh-mmd-btn{padding-left:6px;padding-right:6px}.dsh-mmd-viewer-bar .dsh-mmd-btn:last-child{margin-left:auto}}',
    // LoopX's goal bar sits in the input dock above the composer and is drawn as a tab: no bottom border, square lower corners,
    // and a negative margin that tucks it three pixels under the card so the card's top edge would serve as its own. The card
    // paints over it and has rounded corners, so the bar had no lower edge at all (and its buttons touched the card). It is the
    // dock's one entry that holds a `section[aria-busy]`, found by that structure and by the CSS-module suffix of the dock
    // (the hash is the bundle's). The strip is given its own border and radius and the dock's own gap separates it from the card.
    '[data-slot="conversation.input.dock"] > [class$="_dock"]:has(> section[aria-busy]){margin-bottom:0}',
    '[data-slot="conversation.input.dock"] > [class$="_dock"] > section[aria-busy]{border-bottom:1px solid var(--color-border,var(--dsw-alias-border-l1));border-radius:12px}',
    // The `/` menu lists every skill with the description of its SKILL.md, which is written for the model, in English, while
    // the commands above it carry the platform's own Chinese lines. The text is data the host answers (`skills/list`, the
    // kernel's own `ui-skill` source) and no locale key or slot reaches it, so the skill rows show their name alone; the
    // Chinese line of each skill is on the 插件与技能 page. Commands and the other sources keep theirs.
    // The row's name is held to 40% of the row to leave room for the description, so with the description gone it gets the row.
    '[id^="dsh-slash-option-skill-"] [class$="_itemDescription"]{display:none}',
    '[id^="dsh-slash-option-skill-"] [class$="_itemName"]{max-width:100%}',
    // TaskManagerPage (schedules panel): Frontier Porcelain Indigo & Liquid Glass design language.
    ...schedulePageStylesheet('', ''),
  ].join('\n');
}

/**
 * The address a click on a link in an answer points at, or null when the click is not on one of the answer's own prose links.
 *
 * It is the answer's prose and nothing else: an anchor inside an `assistant-step` flow item (the chat's own data attribute, the
 * one the stylesheet above already names), outside every block of ours that the step also holds (each carries a `data-evimed-*`
 * attribute: the source cards, the reply check, the delivered files, the notices), and outside a button, a dialog or a menu.
 * Tool rows, the user's turn, the composer, the right pane and the sidebar are not flow items of that kind, so none of their
 * links is reached. A plain primary click only -- a modified one keeps whatever the kernel does with it -- and only an http(s) address.
 *
 * @param {any} event A click.
 * @returns {string | null}
 */
export function answerLinkClicked(event) {
  if (!event || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return null;
  const start = event.target && typeof event.target.closest === 'function' ? event.target : event.target?.parentElement;
  const anchor = start && typeof start.closest === 'function' ? start.closest('a[href]') : null;
  if (!anchor || anchor.hasAttribute('download')) return null;
  const step = anchor.closest('[data-chat-flow-kind="assistant-step"]');
  if (!step) return null;
  if (anchor.closest('button,[role="button"],[role="dialog"],[role="menu"],[role="tooltip"]')) return null;
  for (let node = anchor; node && node !== step; node = node.parentElement) {
    for (const attribute of Array.from(node.attributes ?? [])) if (/^data-evimed-/.test(/** @type {any} */ (attribute).name)) return null;
  }
  let url;
  try { url = new URL(anchor.href); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url.href;
}

/**
 * Bare source addresses in an explicitly labelled reference section of one native answer.
 *
 * Read against ui-chat/primitives 0.2.1-rc.5: MarkdownAnchor draws a decorative SVG and the authored text; MarkdownText and
 * MarkdownDelegate expose navigation, not a link-label renderer. This adapter uses semantic headings/paragraphs and the
 * chat's existing flow marker, never a React/private-module hook. Remove it when the published Markdown API can supply a
 * visual URL label while preserving its source text and native copy. A markup change fails open to the full original URL.
 * @param {any} step Native assistant-step flow item.
 * @returns {{ anchor: any, href: string, label: string }[]}
 */
export function referenceLinksInStep(step) {
  if (!step?.matches?.('[data-chat-flow-kind="assistant-step"]')) return [];
  /** @param {any} element */
  const native = (element) => {
    if (element.closest('[data-chat-flow-kind]') !== step
      || element.closest('pre,code,blockquote,button,[role="button"],[role="dialog"],[role="menu"],[role="tooltip"],[data-slot="conversation.chat.reasoning.body"]')) return false;
    for (let node = element; node && node !== step; node = node.parentElement) {
      for (const attribute of Array.from(node.attributes ?? [])) if (/^data-evimed-/.test(/** @type {any} */ (attribute).name)) return false;
    }
    return true;
  };
  const referenceHeading = /^(?:参考文献|参考资料|参考来源|文献来源|references|bibliography|sources)(?:\s*[（(][^()（）]{1,40}[)）])?\s*[：:]?$/iu;
  /** @type {number | null} */
  let level = null;
  /** @type {any} The semantic section's parent also bounds separate native Markdown blocks. */
  let referenceRoot = null;
  let paragraphHeading = false;
  /** @param {any} element A whole bold paragraph, not bold words inside ordinary prose or a bibliography entry. */
  const strongHeading = (element) => element.tagName === 'P' && element.children.length === 1
    && element.firstElementChild.tagName === 'STRONG' && element.textContent.trim() !== ''
    && Array.from(element.childNodes).every((/** @type {any} */ child) => child.nodeType === 1 || child.nodeType === 3 && child.textContent.trim() === '');
  /** @type {{ anchor: any, href: string, label: string }[]} */
  const links = [];
  for (const element of step.querySelectorAll('h1,h2,h3,h4,h5,h6,p,a[href]')) {
    if (!native(element)) continue;
    const heading = /^H([1-6])$/.exec(element.tagName);
    if (heading || element.tagName === 'P') {
      if (referenceHeading.test(element.textContent.trim())) {
        level = heading ? Number(heading[1]) : 6;
        referenceRoot = element.parentElement;
        paragraphHeading = !heading;
      }
      else if (heading && level !== null && Number(heading[1]) <= level) level = null;
      else if (level !== null && paragraphHeading && element.parentElement === referenceRoot && strongHeading(element)) level = null;
      continue;
    }
    if (level === null || !referenceRoot?.contains(element) || element.closest('h1,h2,h3,h4,h5,h6') || element.hasAttribute('download')) continue;
    // Native plain links contain only text and their decorative SVG. An authored formatted/image label is meaningful.
    if (Array.from(element.children).some((/** @type {any} */ child) => child.localName !== 'svg')) continue;
    const text = Array.from(element.childNodes).filter((/** @type {any} */ child) => child.nodeType === 3)
      .map((/** @type {any} */ child) => child.textContent).join('').trim();
    const href = element.getAttribute('href');
    if (!/^https?:\/\//iu.test(text) || /\s/u.test(text) || !/^https?:\/\//iu.test(href ?? '')) continue;
    try {
      const address = new URL(href);
      if (address.origin === step.ownerDocument?.location?.origin) continue;
      if (new URL(text).href === address.href) links.push({ anchor: element, href, label: `查看来源：${address.hostname}` });
    } catch { /* malformed or incomplete streaming URLs retain their full text */ }
  }
  return links;
}

/** Find a title only when the authored author/title/metadata boundaries are
 * unambiguous. The native text remains untouched, including for selection.
 * @param {any} anchor @returns {{entry: any, label: string, range: any, titleText: string, metadata: string} | null}
 */
export function referenceEntryForLink(anchor) {
  const entry = anchor.closest('li');
  if (!entry || entry.parentElement?.tagName !== 'OL' || entry.querySelectorAll('a[href]').length !== 1
    || entry.querySelector('button,input,select,textarea,[role="button"],[contenteditable="true"]')) return null;
  const doc = entry.ownerDocument;
  const walker = doc.createTreeWalker(entry, 4);
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest('a,svg,pre,code,blockquote,[data-evimed-reference-presentation]')) continue;
    if (node.nodeValue?.trim()) nodes.push(node);
  }
  // A single authored prose node means the offsets refer to original text;
  // formatted, fragmented or unfinished entries keep their source link.
  if (nodes.length !== 1) return null;
  node = nodes[0];
  // A nested inline element can own an explicit font size. Leave that native
  // presentation untouched rather than risking a second visible copy.
  if (node.parentElement !== entry
    && !(node.parentElement?.tagName === 'P' && node.parentElement.parentElement === entry)) return null;
  const text = node.nodeValue ?? '';
  /** @param {number} start @param {number} end */
  const result = (start, end) => {
    const title = text.slice(start, end).trim();
    const range = doc.createRange();
    range.setStart(node, start); range.setEnd(node, end);
    return { entry, label: `查看参考文献：${title.slice(0, 300)}`, range, titleText: title,
      metadata: `${text.slice(0, start).trim()} ${text.slice(end).trim()}`.trim() };
  };

  // A Chinese drug label has a named source and an explicitly labelled
  // revision date. Keep the date alongside the source, below the title.
  const chineseSource = /^(?:\s*\[\d+\]\s*)?[\p{Script=Han}A-Za-z\d·、（）()\s-]{2,90}?[.。]\s*/u.exec(text);
  if (chineseSource && /\p{Script=Han}/u.test(chineseSource[0])) {
    const start = chineseSource[0].length;
    const rest = text.slice(start);
    const label = /^(.+?说明书)(\s*[（(](?:修订|修改|更新|核准)日期\s*\d{4}[-–—/]\d{1,2}[-–—/]\d{1,2}[）)]\s*[.。]?\s*)$/u.exec(rest);
    if (label && label[1].length >= 4) return result(start, start + label[1].length);
    // The issue year belongs to the safety bulletin's title; its separate
    // trailing date is publication metadata.
    const bulletin = /^(药物警戒快讯\s*\d{4}\s*年.+?[.。])\s*(\d{4}[-–—/]\d{1,2}[-–—/]\d{1,2})[.。]?\s*$/u.exec(rest);
    if (bulletin && bulletin[1].length >= 12) return result(start, start + bulletin[1].length);
    return null;
  }

  // A dotted initialism followed by FDA and a labelled, dated communication
  // is a full corporate source, not the first initial of a person.
  const authority = /^(?:\s*\[\d+\]\s*)?(?:[A-Z]\.){2,}\s+FDA\.\s+/u.exec(text);
  if (authority) {
    const start = authority[0].length;
    const rest = text.slice(start);
    const communication = /^(.{12,}?)(\s*[（(]Drug Safety Communication[）)]\s*[.。]\s*\d{4}[-–—/]\d{1,2}[-–—/]\d{1,2}[.。]?\s*)$/iu.exec(rest);
    if (communication) return result(start, start + communication[1].length);
    return null;
  }

  const authorEnd = text.search(/\.\s+/u);
  if (authorEnd < 0) return null;
  const author = text.slice(0, authorEnd).trim().replace(/^\[\d+\]\s*/u, '');
  // Vancouver author names/initials and a single named institution only.
  if (author.length < 4 || !/(?:\b[A-Z]{1,3}|\bet al|^[A-Z][A-Za-z\d-]{3,})$/u.test(author)) return null;
  const start = authorEnd + (text.slice(authorEnd).match(/^\.\s+/u)?.[0].length ?? 0);
  const titleAndTail = text.slice(start);
  const endMatch = /[.!?。！？](?=\s+\S)/u.exec(titleAndTail);
  if (!endMatch || endMatch.index < 8) return null;
  const end = start + endMatch.index + 1;
  const title = text.slice(start, end).trim();
  const tail = text.slice(end).trim();
  // A short period-terminated title with a continuation beginning in lower
  // case, an initial, or a known abbreviation is not safely separable.
  const publishedAfter = /^[^.!?]{2,120}(?:\.|,)\s*(?:19|20)\d{2}\b/u.test(tail);
  const datedQuestion = /[?！？]$/u.test(title) && /^(?:19|20)\d{2}\b/u.test(tail);
  if ((!publishedAfter && !datedQuestion) || /^[a-z]/u.test(tail)
    || /^(?:volume|vol|issue|published|publication|online|pages?|pp|supplement|suppl|doi|第\s*\d+\s*[卷期页])\b/iu.test(tail)
    || /(?:\b(?:vs|et al|e\.g|i\.e|Dr|Mr|Mrs|Prof|St|Mt|No|Fig|Vol|Jr|Sr)|\b[A-Z])\.$/iu.test(title)) return null;
  return result(start, end);
}

/**
 * Same-frame presentation only. Stream updates are batched per frame and only changed assistant steps are scanned. The
 * authored text, href and native event handlers are never written; teardown removes the owned projection and attributes.
 * @param {any} target Browser global.
 * @returns {() => void} Release the observer, pending frame and owned presentation.
 */
export function installReferenceLinkPresentation(target) {
  const doc = target?.document;
  if (!doc?.querySelectorAll || !doc.documentElement || typeof target.MutationObserver !== 'function') return () => {};
  const marker = 'evimed-reference-url';
  /** @type {Map<any, {step: any, href: string, marker: string, hadClass: boolean, entry: any, entryHadClass: boolean, entryLabel: string | null, display: any, click: any, range: any, title: string | null, aria: string | null, installedTitle: string | null, installedAria: string | null}>} */
  const marked = new Map();
  /** @type {Set<any>} */
  const dirty = new Set();
  let disposed = false;
  let pending = false;
  /** @type {number | null} */
  let frame = null;
  /** @param {any} anchor */
  const restore = (anchor) => {
    const previous = marked.get(anchor);
    if (!previous) return;
    if (!previous.hadClass) anchor.classList.remove(previous.marker);
    if (previous.entry) {
      previous.display?.removeEventListener('click', previous.click);
      previous.display?.remove();
      if (!previous.entryHadClass) previous.entry.classList.remove('evimed-reference-entry');
    }
    for (const [name, original, installed] of [['title', previous.title, previous.installedTitle], ['aria-label', previous.aria, previous.installedAria]]) {
      if (installed !== null && anchor.getAttribute(name) === installed) {
        if (original === null) anchor.removeAttribute(name); else anchor.setAttribute(name, original);
      }
    }
    marked.delete(anchor);
  };
  const flush = () => {
    pending = false; frame = null;
    if (disposed) return;
    for (const [anchor, previous] of marked) if (!anchor.isConnected || anchor.closest('[data-chat-flow-kind="assistant-step"]') !== previous.step) restore(anchor);
    for (const step of dirty) {
      const links = step.isConnected ? referenceLinksInStep(step) : [];
      const eligible = new Set(links.map(link => link.anchor));
      for (const [anchor, previous] of marked) if (previous.step === step && !eligible.has(anchor)) restore(anchor);
      for (const { anchor, href, label } of links) {
        const card = referenceEntryForLink(anchor);
        const existing = marked.get(anchor);
        if (existing?.href === href && existing.entry === (card?.entry ?? null) && existing.entryLabel === (card?.label ?? null)
          && (!card || existing.range?.startContainer === card.range.startContainer && existing.range?.startOffset === card.range.startOffset
            && existing.range?.endContainer === card.range.endContainer && existing.range?.endOffset === card.range.endOffset
            && existing.display?.isConnected && existing.display.parentElement === card.entry
            && existing.display.querySelector('.evimed-reference-title')?.textContent === card.titleText
            && existing.display.querySelector('.evimed-reference-metadata')?.textContent === card.metadata)) continue;
        restore(anchor);
        const title = anchor.getAttribute('title'), aria = anchor.getAttribute('aria-label');
        const itemMarker = card ? 'evimed-reference-entry-target' : marker;
        const entry = card?.entry ?? null;
        const display = card ? doc.createElement('span') : null;
        let titleFace = null;
        if (display && card) {
          display.setAttribute('data-evimed-reference-presentation', '');
          // The native authored text and anchor remain the accessible source;
          // this selection-friendly visual projection never becomes a second link.
          display.setAttribute('aria-hidden', 'true');
          titleFace = doc.createElement('span'); titleFace.className = 'evimed-reference-title'; titleFace.textContent = card.titleText;
          const metadata = doc.createElement('span'); metadata.className = 'evimed-reference-metadata'; metadata.textContent = card.metadata;
          display.append(titleFace, metadata);
        }
        const click = (/** @type {any} */ event) => {
          if (event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey) return;
          if (!titleFace?.contains(event.target)) return;
          const start = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
          if (start?.closest?.('a,button,input,select,textarea,[role="button"]')) return;
          const selection = doc.getSelection();
          if (selection && !selection.isCollapsed) return;
          if (event.ctrlKey || event.metaKey) anchor.dispatchEvent(new target.MouseEvent('click', {
            bubbles: true, cancelable: true, view: target, button: 0, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
          }));
          else anchor.click();
        };
        marked.set(anchor, { step, href, marker: itemMarker, hadClass: anchor.classList.contains(itemMarker), entry,
          entryHadClass: entry?.classList.contains('evimed-reference-entry') ?? false, entryLabel: card?.label ?? null, display, click, range: card?.range, title, aria,
          installedTitle: title === null ? href : null, installedAria: aria === null ? card?.label ?? label : null });
        anchor.classList.add(itemMarker);
        if (entry && display) { entry.classList.add('evimed-reference-entry'); display.addEventListener('click', click); entry.appendChild(display); }
        if (title === null) anchor.setAttribute('title', href);
        if (aria === null) anchor.setAttribute('aria-label', card?.label ?? label);
      }
    }
    dirty.clear();
  };
  const schedule = () => {
    if (pending || disposed) return;
    pending = true;
    if (typeof target.requestAnimationFrame === 'function') frame = target.requestAnimationFrame(flush);
    else Promise.resolve().then(flush);
  };
  /** @param {any} node */
  const queue = (node) => {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    const step = element?.closest?.('[data-chat-flow-kind="assistant-step"]');
    if (step) dirty.add(step);
    for (const child of element?.querySelectorAll?.('[data-chat-flow-kind="assistant-step"]') ?? []) dirty.add(child);
  };
  for (const step of doc.querySelectorAll('[data-chat-flow-kind="assistant-step"]')) dirty.add(step);
  flush();
  const observer = new target.MutationObserver((/** @type {any[]} */ records) => {
    for (const record of records) {
      queue(record.target);
      for (const node of record.addedNodes ?? []) queue(node);
    }
    if (dirty.size || marked.size) schedule();
  });
  observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'data-chat-flow-kind'] });
  return () => {
    disposed = true; observer.disconnect();
    if (frame !== null && typeof target.cancelAnimationFrame === 'function') target.cancelAnimationFrame(frame);
    for (const anchor of marked.keys()) restore(anchor);
    dirty.clear();
  };
}

/** The same-frame bootstrap owns this small presentation sheet, independently of the image-baked native client bundle. */
export function referenceLinkStylesheet() {
  const referenceList = 'ol:is(:has(>li.evimed-reference-entry),:has(>li a.evimed-reference-url))';
  return [
    // Keep the native ordered list and its authored text. A bounded measure,
    // hanging list marker and consistent spacing make long citations easier to scan.
    `${referenceList}{max-width:88ch;margin-block:12px 16px;padding-inline-start:1.75rem}`,
    `${referenceList}>li{padding-inline-start:0.25rem;margin-block:0 16px;line-height:1.65;overflow-wrap:anywhere}`,
    `${referenceList}>li:last-child{margin-block-end:0}`,
    'li.evimed-reference-entry{position:relative;font-size:0!important;user-select:none}',
    'li.evimed-reference-entry::marker{font-size:var(--dsh-content-font-size,14px);color:var(--dsw-alias-label-primary,currentColor)}',
    'li.evimed-reference-entry>p{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);font-size:0!important}',
    'li.evimed-reference-entry [data-evimed-reference-presentation]{display:contents;font-size:var(--dsh-content-font-size,14px)!important;line-height:1.5;user-select:text}',
    'li.evimed-reference-entry .evimed-reference-title{display:inline;color:var(--dsw-alias-link,#0a5dc1);cursor:pointer}',
    'li.evimed-reference-entry .evimed-reference-title:hover,li.evimed-reference-entry:focus-within .evimed-reference-title{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}',
    'li.evimed-reference-entry .evimed-reference-metadata{display:block;margin-top:4px;color:var(--dsw-alias-label-secondary,#64748b);font-size:0.92em;overflow-wrap:anywhere}',
    'li.evimed-reference-entry:focus-within .evimed-reference-title{outline:2px solid var(--dsw-alias-brand-primary,#0a5dc1);outline-offset:2px}',
    'a.evimed-reference-entry-target{position:absolute!important;inset:0 auto auto 0!important;width:1px!important;height:1px!important;overflow:hidden!important;clip-path:inset(50%)!important;white-space:nowrap!important}',
    '@media (forced-colors:active){li.evimed-reference-entry .evimed-reference-title{color:LinkText}li.evimed-reference-entry:focus-within .evimed-reference-title{outline-color:Highlight}}',
    // Keep the raw text selectable/copyable and retain native href/navigation. Generated chrome changes only the visual label.
    'a.evimed-reference-url{display:inline-block;white-space:nowrap;font-size:0 !important;color:var(--dsw-alias-link);border-radius:4px;vertical-align:baseline;text-decoration:none}',
    'a.evimed-reference-url > svg{display:none}',
    'a.evimed-reference-url::after{content:"查看来源";font-size:var(--dsh-content-font-size,14px);line-height:1.5}',
    'a.evimed-reference-url:hover::after,a.evimed-reference-url:focus-visible::after{text-decoration:underline;text-underline-offset:3px}',
    'a.evimed-reference-url:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,currentColor);outline-offset:2px}',
    '@media (forced-colors:active){a.evimed-reference-url{color:LinkText}a.evimed-reference-url::after{text-decoration:underline}a.evimed-reference-url:focus-visible{outline-color:Highlight}}',
  ].join('\n');
}

/**
 * One host-owned presentation installation in the frame's own document. A repeated bootstrap releases its previous observer
 * and style before installing the current one; document destruction needs no page-visibility handler.
 * @param {any} target Browser global.
 */
export function installReferenceLinkBootstrap(target = globalThis) {
  const key = '__EVIMED_REFERENCE_LINKS__';
  if (typeof target[key] === 'function') target[key]();
  const frame = target.__EVIMED_FRAME__;
  const doc = target.document;
  if (frame?.version !== 1 || Array.isArray(frame.off) && frame.off.includes('shell')
    || !doc?.head || typeof doc.createElement !== 'function') return;
  const style = doc.createElement('style');
  style.setAttribute('data-evimed-reference-links', '');
  style.textContent = referenceLinkStylesheet();
  doc.head.appendChild(style);
  /** @type {() => void} */
  let release;
  try { release = installReferenceLinkPresentation(target); }
  catch (error) { style.remove(); throw error; }
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    release(); style.remove();
    if (target[key] === dispose) delete target[key];
  };
  target[key] = dispose;
}

/** Self-contained server-delivered source; no loader imports, upstream edits, transport changes or cross-frame access. */
export function referenceLinkBootstrapSource() {
  return `(() => {\n${[referenceLinksInStep, referenceEntryForLink, installReferenceLinkPresentation, referenceLinkStylesheet, installReferenceLinkBootstrap].map(part => part.toString()).join('\n')}\ntry { installReferenceLinkBootstrap(globalThis); } catch { /* Optional presentation never prevents the native application from booting. */ }\n})();`;
}

/**
 * Frontier Porcelain Indigo & Liquid Glass styles for the TaskManagerPage (`schedules` panel).
 * Shared by both the runtime shell stylesheet and the host-delivered bootstrap override.
 * @param {string} prefix Optional high-specificity ancestor prefix (`html body ` for bootstrap).
 * @param {string} bang Optional `!important` qualifier when overriding baked runtime CSS.
 * @returns {string[]}
 */
function schedulePageStylesheet(prefix, bang) {
  const b = bang;
  const pageRoot = `${prefix}[data-testid="task-manager-page"]`;
  const base = 'light-dark(#f3f6fc,var(--evimed-home-canvas,var(--dsw-alias-bg-base,#0f1318)))';
  const canvas = `radial-gradient(880px 360px at 14% 0%,light-dark(rgb(10 93 193 / 9%),rgb(59 130 246 / 15%)),transparent 62%),radial-gradient(760px 340px at 88% 14%,light-dark(rgb(99 102 241 / 8%),rgb(99 102 241 / 13%)),transparent 62%),radial-gradient(760px 320px at 50% 100%,light-dark(rgb(56 189 248 / 8%),rgb(37 99 235 / 12%)),transparent 66%),${base}`;
  const glassCard = `light-dark(rgb(255 255 255 / 68%),rgb(20 27 40 / 60%))`;
  const glassCardBorder = `light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 10%))`;
  const glassCardShadow = `0 10px 28px -14px light-dark(rgb(15 23 42 / 12%),rgb(0 0 0 / 50%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 6%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 11%))`;
  const glassInput = `light-dark(rgb(255 255 255 / 76%),rgb(15 21 32 / 62%))`;
  const glassInputBorder = `light-dark(rgb(15 23 42 / 9%),rgb(255 255 255 / 12%))`;
  const glassFocusBorder = `light-dark(rgb(59 130 246 / 68%),rgb(125 211 252 / 50%))`;
  // Match the Frontier filter/search glass controls in both color schemes.
  const glassBtnBg = `linear-gradient(152deg,light-dark(rgb(255 255 255 / 64%),rgb(42 54 78 / 50%)) 0%,light-dark(rgb(255 255 255 / 38%),rgb(20 27 40 / 46%)) 48%,light-dark(rgb(240 247 255 / 50%),rgb(28 38 58 / 54%)) 100%)`;
  const glassBtnHover = `linear-gradient(152deg,light-dark(rgb(255 255 255 / 78%),rgb(52 68 96 / 62%)) 0%,light-dark(rgb(255 255 255 / 54%),rgb(26 35 52 / 58%)) 48%,light-dark(rgb(242 248 255 / 66%),rgb(36 48 72 / 66%)) 100%)`;
  const glassBtnBorder = `light-dark(rgb(255 255 255 / 72%),rgb(255 255 255 / 12%))`;
  const glassBtnHoverBorder = `light-dark(rgb(147 197 253 / 85%),rgb(125 211 252 / 34%))`;
  const glassBtnShadow = `0 4px 14px -6px rgb(15 23 42 / 12%),0 0 0 0.5px rgb(15 23 42 / 5%),inset 0 1px 0 rgb(255 255 255 / 92%)`;
  const glassRoseBg = `linear-gradient(180deg,light-dark(rgb(255 255 255 / 82%),rgb(255 255 255 / 16%)) 0%,light-dark(rgb(254 226 226 / 52%),rgb(244 63 94 / 16%)) 48%,light-dark(rgb(254 205 211 / 62%),rgb(225 29 72 / 22%)) 100%)`;
  const glassRoseHover = `linear-gradient(180deg,light-dark(rgb(255 255 255 / 90%),rgb(255 255 255 / 22%)) 0%,light-dark(rgb(254 226 226 / 68%),rgb(244 63 94 / 26%)) 48%,light-dark(rgb(254 205 211 / 78%),rgb(225 29 72 / 32%)) 100%)`;
  const glassRoseBorder = `light-dark(rgb(254 202 202 / 90%),rgb(251 113 133 / 38%))`;
  const glassRoseShadow = `0 6px 16px -6px light-dark(rgb(225 29 72 / 18%),rgb(0 0 0 / 56%)),0 0 0 0.5px light-dark(rgb(225 29 72 / 24%),rgb(251 113 133 / 28%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 22%)),inset 0 -1px 0 light-dark(rgb(225 29 72 / 14%),rgb(0 0 0 / 28%))`;
  return [
    `${pageRoot}{background:${canvas}${b};color:var(--dsw-alias-label-primary)${b};}`,
    `${pageRoot} [class$="_listPane"],${pageRoot} [class$="_pageScroll"]{background:transparent${b};}`,
    `${pageRoot} [class$="_pageContent"]{max-width:960px${b};padding:0 clamp(20px,3.5vw,40px) 48px${b};}`,
    `${pageRoot} [class$="_pageHeading"]{margin-bottom:20px${b};padding-top:calc(26px + var(--dsh-frame-top-clearance,0px))${b};}`,
    `${pageRoot} [class$="_pageHeading"] h1{font-size:24px${b};font-weight:600${b};line-height:32px${b};letter-spacing:-0.02em${b};color:var(--dsw-alias-label-primary)${b};}`,
    `${pageRoot} [class$="_createGroup"]{border-radius:999px${b};overflow:hidden${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};}`,
    `${pageRoot} [class*="_createPrimary"]{height:34px${b};padding:0 14px 0 16px${b};border:0${b};border-radius:999px 0 0 999px${b};background:transparent${b};color:var(--dsw-alias-label-primary)${b};font-size:13px${b};font-weight:600${b};box-shadow:none${b};backdrop-filter:none${b};-webkit-backdrop-filter:none${b};}`,
    `${pageRoot} [class*="_createMore"]{height:34px${b};width:32px${b};padding:0${b};border:0${b};border-left:1px solid light-dark(rgb(15 23 42 / 9%),rgb(255 255 255 / 12%))${b};border-radius:0 999px 999px 0${b};background:transparent${b};color:var(--dsw-alias-label-primary)${b};box-shadow:none${b};backdrop-filter:none${b};-webkit-backdrop-filter:none${b};}`,
    `${pageRoot} :is([class*="_createPrimary"],[class*="_createMore"]):hover:not(:disabled){background:light-dark(rgb(255 255 255 / 40%),rgb(255 255 255 / 8%))${b};}`,
    `${pageRoot} [class$="_createGroup"]:has(:is([class*="_createPrimary"],[class*="_createMore"]):hover:not(:disabled)){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} button[class*="_button_"]:not(:is([class*="_primary"],[class*="_createPrimary"],[class*="_createMore"],[class*="_emptyAction"],[class*="_deleteButton"])){border-radius:999px${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};color:var(--dsw-alias-label-primary)${b};font-weight:500${b};transition:background 140ms ease,border-color 140ms ease,box-shadow 140ms ease,color 140ms ease${b};}`,
    `${pageRoot} button[class*="_button_"]:not(:is([class*="_primary"],[class*="_createPrimary"],[class*="_createMore"],[class*="_emptyAction"],[class*="_deleteButton"])):hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} button[class*="_button_"][class*="_primary"]:not([class*="_createPrimary"]):not([class*="_createMore"]){border-radius:999px${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};color:var(--dsw-alias-label-primary)${b};font-weight:600${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};}`,
    `${pageRoot} button[class*="_button_"][class*="_primary"]:not([class*="_createPrimary"]):not([class*="_createMore"]):hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} button[class*="_deleteButton"]{border-radius:999px${b};border:1px solid ${glassRoseBorder}${b};background:${glassRoseBg}${b};color:var(--dsw-alias-state-error-primary)${b};font-weight:500${b};box-shadow:${glassRoseShadow}${b};backdrop-filter:blur(18px) saturate(195%)${b};-webkit-backdrop-filter:blur(18px) saturate(195%)${b};}`,
    `${pageRoot} button[class*="_deleteButton"]:hover:not(:disabled){background:${glassRoseHover}${b};}`,
    `${pageRoot} [class$="_confirmDialog"]{border-radius:22px${b};border:1px solid ${glassCardBorder}${b};background:${glassCard}${b};box-shadow:${glassCardShadow}${b};backdrop-filter:blur(22px) saturate(190%)${b};-webkit-backdrop-filter:blur(22px) saturate(190%)${b};}`,
    `${pageRoot} [class$="_filters"]{margin-bottom:14px${b};}`,
    `${pageRoot} [class$="_filterTabs"]{display:inline-flex${b};flex-wrap:wrap${b};width:fit-content${b};max-width:100%${b};align-items:center${b};gap:2px${b};padding:3px${b};border-radius:999px${b};border:1px solid light-dark(rgb(255 255 255 / 84%),rgb(255 255 255 / 10%))${b};background:light-dark(rgb(255 255 255 / 58%),rgb(22 28 38 / 72%))${b};box-shadow:0 4px 14px -6px light-dark(rgb(15 23 42 / 10%),rgb(0 0 0 / 48%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),transparent),inset 0 1px 0 light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 8%))${b};backdrop-filter:blur(14px) saturate(180%)${b};-webkit-backdrop-filter:blur(14px) saturate(180%)${b};}`,
    `${pageRoot} [class$="_filterTabs"] > button{height:28px${b};padding:0 14px${b};border-radius:999px${b};font-size:13px${b};line-height:20px${b};font-weight:500${b};color:var(--dsw-alias-label-secondary)${b};background:transparent${b};box-shadow:none${b};transition:background-color 140ms ease,color 140ms ease,box-shadow 140ms ease${b};}`,
    `${pageRoot} [class$="_filterTabs"] > button:not([aria-pressed="true"]):not([class*="_filterTabActive"]):hover{background:light-dark(rgb(255 255 255 / 54%),rgb(255 255 255 / 7%))${b};color:var(--dsw-alias-label-primary)${b};}`,
    `${pageRoot} [class$="_filterTabs"] > :is([class*="_filterTabActive"],button[aria-pressed="true"]){background:light-dark(#ffffff,rgb(42 54 78 / 88%))${b};color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)${b};font-weight:600${b};box-shadow:0 1px 4px light-dark(rgb(15 23 42 / 10%),rgb(0 0 0 / 40%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 5%),rgb(255 255 255 / 12%))${b};}`,
    `${pageRoot} [class$="_searchTools"]{--task-search-height:40px${b};gap:10px${b};margin-bottom:18px${b};}`,
    `${pageRoot} [class$="_searchField"]{height:40px${b};padding:0 14px${b};border-radius:999px${b};border:1px solid ${glassCardBorder}${b};background:${glassCard}${b};box-shadow:${glassCardShadow}${b};backdrop-filter:blur(16px) saturate(180%)${b};-webkit-backdrop-filter:blur(16px) saturate(180%)${b};transition:border-color 140ms ease,background 140ms ease,box-shadow 140ms ease${b};}`,
    `${pageRoot} [class$="_searchField"]:hover{border-color:${glassFocusBorder}${b};background:light-dark(rgb(255 255 255 / 82%),rgb(24 32 48 / 70%))${b};}`,
    `${pageRoot} [class$="_searchField"]:focus-within{border-color:${glassFocusBorder}${b};background:light-dark(rgb(255 255 255 / 92%),rgb(26 35 52 / 78%))${b};box-shadow:0 0 0 3px light-dark(rgb(37 99 235 / 12%),rgb(125 211 252 / 16%)),${glassCardShadow}${b};}`,
    `${pageRoot} [class$="_searchField"] :is(input,[class*="_wrap_"]):focus-visible{outline:none${b};}`,
    `${pageRoot} button[class*="_catalogMore"]{width:40px${b};height:40px${b};padding:0${b};border-radius:999px${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};}`,
    `${pageRoot} button[class*="_catalogMore"]:hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} [class$="_list"] > [class$="_empty"]{margin-top:8px${b};padding:52px 28px${b};border-radius:22px${b};border:1px solid ${glassCardBorder}${b};background:${glassCard}${b};box-shadow:0 16px 40px -18px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 55%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 5%),rgb(255 255 255 / 6%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 95%),rgb(255 255 255 / 12%))${b};backdrop-filter:blur(18px) saturate(185%)${b};-webkit-backdrop-filter:blur(18px) saturate(185%)${b};}`,
    `${pageRoot} [class$="_empty"] :is(h2,h3,[class$="_emptyTitle"]){font-size:15px${b};font-weight:500${b};color:var(--dsw-alias-label-secondary)${b};}`,
    `${pageRoot} button[class*="_emptyAction"]{margin-top:18px${b};height:36px${b};padding:0 22px${b};border:1px solid ${glassBtnBorder}${b};border-radius:999px${b};background:${glassBtnBg}${b};color:var(--dsw-alias-label-primary)${b};font-weight:600${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};}`,
    `${pageRoot} button[class*="_emptyAction"]:hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} [class$="_listRows"]{gap:10px${b};}`,
    `${pageRoot} [class$="_listRows"] > li > button{box-sizing:border-box${b};padding:14px 16px${b};gap:14px${b};border-radius:16px${b};border:1px solid ${glassCardBorder}${b};background:${glassCard}${b};box-shadow:${glassCardShadow}${b};backdrop-filter:blur(14px) saturate(175%)${b};-webkit-backdrop-filter:blur(14px) saturate(175%)${b};transition:transform 140ms ease,border-color 140ms ease,background 140ms ease,box-shadow 140ms ease${b};}`,
    `${pageRoot} [class$="_listRows"] > li > button:hover{border-color:${glassFocusBorder}${b};background:light-dark(rgb(255 255 255 / 86%),rgb(26 35 52 / 72%))${b};box-shadow:0 12px 28px -14px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 55%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 10%),rgb(125 211 252 / 16%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 14%))${b};}`,
    `${pageRoot} [class$="_listRows"] > li > button:is([class*="_selectedRow"],[aria-expanded="true"]){border-color:light-dark(rgb(37 99 235 / 42%),rgb(125 211 252 / 46%))${b};background:linear-gradient(145deg,light-dark(rgb(236 244 255 / 92%),rgb(30 52 88 / 70%)) 0%,light-dark(rgb(255 255 255 / 84%),rgb(24 36 58 / 68%)) 100%)${b};box-shadow:0 12px 28px -12px light-dark(rgb(37 99 235 / 22%),rgb(0 0 0 / 60%)),0 0 0 1px light-dark(rgb(37 99 235 / 14%),rgb(125 211 252 / 22%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 18%))${b};}`,
    `${pageRoot} [class$="_listRows"] > li > button[class*="_endedRow"]:not([class*="_selectedRow"]):not([aria-expanded="true"]){background:light-dark(rgb(255 255 255 / 46%),rgb(16 22 33 / 44%))${b};}`,
    `${pageRoot} [class$="_rowGlyph"]{box-sizing:border-box${b};width:32px${b};height:32px${b};padding:7px${b};margin-top:0${b};border-radius:10px${b};background:light-dark(rgb(10 93 193 / 9%),rgb(56 189 248 / 14%))${b};color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)${b};}`,
    `${pageRoot} [class*="_endedRow"] [class$="_rowGlyph"]{background:light-dark(rgb(100 116 139 / 10%),rgb(148 163 184 / 12%))${b};color:var(--dsw-alias-label-tertiary)${b};}`,
    `${pageRoot} [class$="_rowTitle"]{font-size:14.5px${b};font-weight:600${b};line-height:22px${b};color:var(--dsw-alias-label-primary)${b};}`,
    `${pageRoot} [class$="_rowSummary"]{margin-top:3px${b};font-size:12.5px${b};line-height:20px${b};color:var(--dsw-alias-label-tertiary)${b};}`,
    `${pageRoot} [class$="_notice"]{border:1px solid light-dark(rgb(147 197 253 / 60%),rgb(56 189 248 / 20%))${b};background:light-dark(rgb(239 246 255 / 74%),rgb(23 37 64 / 64%))${b};border-radius:14px${b};color:var(--dsw-alias-label-secondary)${b};}`,
    `${pageRoot} [class$="_detail"]{--detail-gutter:24px;margin:12px 12px 12px 0${b};border-radius:22px${b};border:1px solid ${glassCardBorder}${b};border-left:1px solid ${glassCardBorder}${b};background:light-dark(rgb(255 255 255 / 72%),rgb(19 26 38 / 72%))${b};box-shadow:0 18px 46px -18px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 62%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 95%),rgb(255 255 255 / 14%))${b};backdrop-filter:blur(22px) saturate(185%)${b};-webkit-backdrop-filter:blur(22px) saturate(185%)${b};overflow:hidden${b};}`,
    `${pageRoot} [class$="_tabBody"] > [class$="_detail"]{margin:0${b};border-radius:0${b};border:0${b};box-shadow:none${b};}`,
    `${pageRoot} [class$="_detailTabsBar"]{height:52px${b};min-height:52px${b};padding:0 var(--detail-gutter)${b};background:light-dark(rgb(255 255 255 / 44%),rgb(255 255 255 / 3%))${b};border-bottom:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))${b};align-items:center${b};}`,
    `${pageRoot} [class$="_detailTabs"]{align-self:center${b};flex:0 0 auto${b};gap:2px${b};margin-bottom:0${b};padding:2px${b};border-radius:999px${b};border:1px solid light-dark(rgb(255 255 255 / 82%),rgb(255 255 255 / 10%))${b};background:light-dark(rgb(241 245 251 / 78%),rgb(15 21 32 / 72%))${b};box-shadow:inset 0 1px 0 light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 8%))${b};}`,
    `${pageRoot} [class$="_detailTabs"] > button{display:inline-flex${b};align-items:center${b};justify-content:center${b};height:28px${b};padding:0 14px${b};border-radius:999px${b};font-size:13px${b};line-height:18px${b};font-weight:500${b};color:var(--dsw-alias-label-secondary)${b};transition:background-color 140ms ease,color 140ms ease,box-shadow 140ms ease${b};}`,
    `${pageRoot} [class$="_detailTabs"] > button::after{display:none${b};content:none${b};}`,
    `${pageRoot} [class$="_detailTabs"] > button[aria-selected="true"]{background:light-dark(#ffffff,rgb(42 54 78 / 88%))${b};color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)${b};font-weight:600${b};box-shadow:0 1px 4px light-dark(rgb(15 23 42 / 10%),rgb(0 0 0 / 38%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 4%),rgb(255 255 255 / 10%))${b};}`,
    `${pageRoot} [class$="_detailTabs"] > button:not([aria-selected="true"]):hover{background:light-dark(rgb(255 255 255 / 55%),rgb(255 255 255 / 6%))${b};color:var(--dsw-alias-label-primary)${b};}`,
    `${pageRoot} button[class*="_detailIconButton"]{width:30px${b};height:30px${b};padding:0${b};border-radius:999px${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};color:var(--dsw-alias-label-secondary)${b};transition:background 140ms ease,border-color 140ms ease,color 140ms ease,box-shadow 140ms ease${b};}`,
    `${pageRoot} button[class*="_detailIconButton"]:hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};color:var(--dsw-alias-label-primary)${b};}`,
    `${pageRoot} [class$="_detailActions"],${pageRoot} [class$="_tabBody"] > [class$="_detail"] [class$="_detailActions"]{gap:8px${b};margin-right:0${b};}`,
    `${pageRoot} [class$="_readonlyName"]{font-size:20px${b};font-weight:600${b};line-height:28px${b};letter-spacing:-0.015em${b};}`,
    `${pageRoot} [class$="_nextRun"]{display:inline-flex${b};width:fit-content${b};max-width:100%${b};flex-wrap:wrap${b};padding:4px 11px${b};border-radius:12px${b};background:light-dark(rgb(10 93 193 / 8%),rgb(56 189 248 / 12%))${b};color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)${b};font-size:12.5px${b};line-height:20px${b};margin-bottom:20px${b};}`,
    `${pageRoot} [class$="_editorField"]{font-size:13px${b};font-weight:500${b};color:var(--dsw-alias-label-secondary)${b};}`,
    `${pageRoot} [class$="_editorField"] [class*="_wrap_"],${pageRoot} [class$="_editorField"] > input{height:40px${b};padding:0 14px${b};border-radius:14px${b};border:1px solid ${glassInputBorder}${b};background:${glassInput}${b};box-shadow:inset 0 1px 0 light-dark(rgb(255 255 255 / 90%),rgb(255 255 255 / 6%))${b};font-size:14px${b};font-weight:400${b};color:var(--dsw-alias-label-primary)${b};transition:border-color 140ms ease,box-shadow 140ms ease,background 140ms ease${b};}`,
    `${pageRoot} [class$="_editorField"] [class*="_wrap_"]:focus-within,${pageRoot} [class$="_editorField"] > input:focus{border-color:${glassFocusBorder}${b};background:light-dark(#ffffff,rgb(20 27 40 / 84%))${b};box-shadow:0 0 0 3px light-dark(rgb(37 99 235 / 11%),rgb(125 211 252 / 16%))${b};}`,
    `${pageRoot} [class$="_editorField"] [class*="_wrap_"] input{border:0${b};background:transparent${b};font-size:14px${b};color:var(--dsw-alias-label-primary)${b};}`,
    `${pageRoot} [class$="_editorField"] [class*="_wrap_"] input:focus-visible{outline:none${b};}`,
    `${pageRoot} [class$="_instruction"]{border-radius:16px${b};padding:12px 14px${b};border:1px solid ${glassInputBorder}${b};background:${glassInput}${b};box-shadow:inset 0 1px 0 light-dark(rgb(255 255 255 / 90%),rgb(255 255 255 / 6%))${b};font-size:14px${b};font-weight:400${b};color:var(--dsw-alias-label-primary)${b};transition:border-color 140ms ease,box-shadow 140ms ease,background 140ms ease${b};}`,
    `${pageRoot} [class$="_instruction"]:focus{border-color:${glassFocusBorder}${b};background:light-dark(#ffffff,rgb(20 27 40 / 84%))${b};box-shadow:0 0 0 3px light-dark(rgb(37 99 235 / 11%),rgb(125 211 252 / 16%))${b};}`,
    `${pageRoot} [class$="_ruleRows"]{border-radius:16px${b};padding:0 14px${b};border:1px solid ${glassCardBorder}${b};background:light-dark(rgb(255 255 255 / 66%),rgb(24 32 48 / 56%))${b};box-shadow:0 4px 16px -8px light-dark(rgb(15 23 42 / 8%),rgb(0 0 0 / 42%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 5%),transparent),inset 0 1px 0 light-dark(rgb(255 255 255 / 90%),rgb(255 255 255 / 8%))${b};}`,
    `${pageRoot} :is([class$="_ruleRow"],[class$="_ruleRowMenu"]){border-bottom:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%))${b};}`,
    `${pageRoot} [class$="_ruleRows"] > :last-child{border-bottom:0${b};}`,
    `${pageRoot} [class$="_ruleValueFace"]{border-radius:999px${b};padding:0 10px${b};}`,
    `${pageRoot} [class$="_ruleValue"]:not(:disabled):hover [class$="_ruleValueFace"],${pageRoot} [class$="_ruleInput"]:not(:disabled):hover{background:light-dark(rgb(10 93 193 / 7%),rgb(255 255 255 / 8%))${b};}`,
    `${pageRoot} [class$="_ruleIntervalStepper"]{border-radius:999px${b};border:1px solid light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 10%))${b};background:light-dark(rgb(235 243 255 / 78%),rgb(30 41 59 / 76%))${b};}`,
    `${pageRoot} [class$="_ruleWeekdays"] button{border-radius:999px${b};padding:0 11px${b};height:26px${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};}`,
    `${pageRoot} [class$="_ruleWeekdays"] button:not([aria-pressed="true"]):hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} [class$="_ruleWeekdays"] button[aria-pressed="true"]{background:linear-gradient(150deg,light-dark(rgb(219 234 254 / 92%),rgb(37 99 235 / 44%)),light-dark(rgb(191 219 254 / 76%),rgb(14 165 233 / 30%)))${b};border-color:light-dark(rgb(59 130 246 / 52%),rgb(125 211 252 / 50%))${b};box-shadow:0 4px 12px -6px light-dark(rgb(37 99 235 / 32%),rgb(56 189 248 / 32%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 92%),rgb(255 255 255 / 24%))${b};color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)${b};font-weight:600${b};}`,
    `${pageRoot} [class$="_delivery"]{margin:0${b};padding:8px 0${b};}`,
    `${pageRoot} [class$="_delivery"]:before,${pageRoot} [class$="_delivery"]:after{left:7.75px${b};background:light-dark(rgb(10 93 193 / 20%),rgb(125 211 252 / 22%))${b};}`,
    `${pageRoot} [class$="_deliveryGlyph"]{color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)${b};margin-top:14px${b};}`,
    `${pageRoot} [class$="_deliveryBody"]{padding:12px 14px${b};border-radius:14px${b};border:1px solid ${glassCardBorder}${b};background:light-dark(rgb(255 255 255 / 66%),rgb(24 32 48 / 58%))${b};box-shadow:0 4px 14px -8px light-dark(rgb(15 23 42 / 8%),rgb(0 0 0 / 40%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 90%),rgb(255 255 255 / 8%))${b};}`,
    `${pageRoot} [class$="_deliveryHead"] button{height:28px${b};padding:0 12px${b};border-radius:999px${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};font-size:12px${b};font-weight:500${b};}`,
    `${pageRoot} [class$="_deliveryHead"] button:hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} [class$="_retentionRule"]{border-radius:14px${b};border:1px solid ${glassCardBorder}${b};background:light-dark(rgb(239 246 255 / 72%),rgb(24 36 58 / 60%))${b};}`,
    `${pageRoot} [class$="_hostSessionFooter"]{padding:14px var(--detail-gutter)${b};border-top:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))${b};background:light-dark(rgb(255 255 255 / 44%),rgb(19 26 38 / 58%))${b};}`,
    `${pageRoot} [class$="_hostSessionFooter"] button{height:32px${b};padding:0 14px${b};border-radius:999px${b};border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};font-weight:500${b};}`,
    `${pageRoot} [class$="_hostSessionFooter"] button:hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} [class$="_saveFooter"]{padding:16px var(--detail-gutter)${b};border-top:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))${b};background:light-dark(rgb(255 255 255 / 56%),rgb(19 26 38 / 72%))${b};backdrop-filter:blur(14px)${b};-webkit-backdrop-filter:blur(14px)${b};}`,
    `${pageRoot} [class$="_saveFooter"] > button{height:34px${b};padding:0 16px${b};border-radius:999px${b};font-size:13px${b};font-weight:500${b};backdrop-filter:blur(18px) saturate(195%)${b};-webkit-backdrop-filter:blur(18px) saturate(195%)${b};}`,
    `${pageRoot} [class$="_saveFooter"] > button:not([class*="_primary"]){border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};box-shadow:${glassBtnShadow}${b};}`,
    `${pageRoot} [class$="_saveFooter"] > button:not([class*="_primary"]):hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} [class$="_saveFooter"] [class*="_primary"]{border:1px solid ${glassBtnBorder}${b};background:${glassBtnBg}${b};color:var(--dsw-alias-label-primary)${b};font-weight:600${b};text-shadow:none${b};box-shadow:${glassBtnShadow}${b};backdrop-filter:blur(18px) saturate(180%)${b};-webkit-backdrop-filter:blur(18px) saturate(180%)${b};}`,
    `${pageRoot} [class$="_saveFooter"] [class*="_primary"]:hover:not(:disabled){border-color:${glassBtnHoverBorder}${b};background:${glassBtnHover}${b};}`,
    `${pageRoot} :is([class$="_saveFailure"],[class$="_detailNotice"]){background:transparent${b};}`,
    `@media (max-width:760px){${pageRoot} [class$="_detail"]{margin:0${b};border-radius:0${b};border:0${b};flex-basis:100%${b};box-shadow:none${b};}${pageRoot} [class$="_pageHeading"]{padding-top:20px${b};margin-bottom:16px${b};}${pageRoot} [class$="_ruleWeekdays"]{gap:4px${b};}${pageRoot} [class$="_ruleWeekdays"] button{padding:0 9px${b};}}`,
  ];
}

/**
 * Host-delivered Porcelain Indigo canvas & Liquid Glass composer stylesheet for the conversation iframe.
 * Uses `html body` specificity so it stays consistent with the shell even against an already-built runtime image.
 * @returns {string}
 */
function surfaceThemeStylesheet() {
  const home = '[class*="_composerStack"]:has([data-evimed-general-home])';
  const page = '[data-conversation-content]:has([data-evimed-general-home])';
  const card = `${home} [data-composer-card]`;
  const base = 'light-dark(#f3f6fc,var(--evimed-home-canvas,var(--dsw-alias-bg-base,#0f1318)))';
  const canvas = `radial-gradient(880px 360px at 14% 0%,light-dark(rgb(10 93 193 / 9%),rgb(59 130 246 / 15%)),transparent 62%),radial-gradient(760px 340px at 88% 14%,light-dark(rgb(99 102 241 / 8%),rgb(99 102 241 / 13%)),transparent 62%),radial-gradient(760px 320px at 50% 100%,light-dark(rgb(56 189 248 / 8%),rgb(37 99 235 / 12%)),transparent 66%),${base}`;
  const transcript = 'html body [data-conversation-content][data-content-phase="active"]';
  const activeHeader = 'html body :is([data-phase="active"] header[data-window-drag]:has([data-conversation-tabs]),[data-content-phase="active"] header:has([role="tablist"]))';
  const activeWithTabs = 'html body [data-phase="active"]:has(header[data-window-drag] [data-conversation-tabs])';
  const activeTabs = 'html body :is([data-phase="active"] [data-conversation-tabs][role="tablist"],[data-content-phase="active"] [role="tablist"]:has(> [role="tab"]))';
  const headerEmptySlot = ':not(:has(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *))';
  const headerFilledSlot = ':is(button,a,[role="button"],input,select,[role="menuitem"],svg,[data-slot] *)';
  return [
    `html,body{background:${base};}`,
    `html body ${page},html body [data-phase="hero"]:has([data-evimed-general-home]),html body ${page} > [data-conversation-scroll],html body [class$="_scrollBody"]:has([data-evimed-home-brand]):not(:has([data-evimed-module-hero])){background:${canvas}!important;}`,
    // Floating Liquid Glass topbar & Frontier-aligned segmented pill navigation.
    `${activeHeader}{position:absolute!important;inset:0 0 auto 0!important;z-index:12!important;display:grid!important;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr)!important;grid-template-rows:auto!important;align-items:center!important;column-gap:12px!important;row-gap:0!important;min-height:44px!important;padding:6px 20px!important;background:light-dark(rgb(255 255 255 / 48%),rgb(15 21 32 / 58%))!important;backdrop-filter:blur(18px) saturate(190%)!important;-webkit-backdrop-filter:blur(18px) saturate(190%)!important;border-bottom:1px solid light-dark(rgb(255 255 255 / 78%),rgb(255 255 255 / 8%))!important;box-shadow:0 1px 0 light-dark(rgb(15 23 42 / 5%),transparent),0 8px 24px -16px light-dark(rgb(15 23 42 / 10%),rgb(0 0 0 / 45%))!important;}`,
    `${activeHeader} [data-conversation-header-leading]${headerEmptySlot}{display:none!important;}`,
    `${activeHeader} [data-conversation-header-leading]{grid-column:1!important;grid-row:1!important;justify-self:start!important;align-self:center!important;z-index:2!important;margin:0!important;}`,
    `${activeHeader} [class$="_titleRow"]{display:contents!important;}`,
    `${activeHeader} [class$="_tabs"]:has(> [data-conversation-tabs]){grid-column:2!important;grid-row:1!important;order:2!important;justify-self:center!important;align-self:center!important;display:inline-flex!important;flex-wrap:nowrap!important;width:fit-content!important;gap:4px!important;margin:0!important;padding:0!important;}`,
    `${activeHeader} [class$="_titleCluster"]{grid-column:1!important;grid-row:1!important;justify-self:stretch!important;align-self:center!important;min-width:0!important;flex:1 1 0!important;}`,
    `${activeHeader}:has([data-conversation-header-leading] ${headerFilledSlot}) [class$="_titleCluster"]{padding-left:40px!important;}`,
    `${activeHeader} [class$="_crumbCurrent"]{max-width:min(460px,100%)!important;padding:2px 6px!important;font-size:13.5px!important;line-height:20px!important;font-weight:600!important;color:var(--dsw-alias-label-primary)!important;}`,
    `${activeHeader} [class$="_headerUtilities"]${headerEmptySlot}{display:none!important;}`,
    `${activeHeader} [data-conversation-header-corner]${headerEmptySlot}{display:none!important;}`,
    `${activeHeader} :is([class$="_headerUtilities"],[data-conversation-header-corner]){grid-column:3!important;grid-row:1!important;justify-self:end!important;align-self:center!important;margin:0!important;}`,
    `${activeHeader} [class$="_headerUtilities"]:has(~ [data-conversation-header-corner] ${headerFilledSlot}){margin-right:40px!important;}`,
    `${activeHeader} [data-conversation-header-corner] button{border-radius:999px!important;transition:background-color 140ms ease,color 140ms ease;}`,
    `${activeHeader} [data-conversation-header-corner] button:hover{background:light-dark(rgb(255 255 255 / 68%),rgb(255 255 255 / 10%))!important;color:var(--dsw-alias-label-primary)!important;}`,
    `@media (max-width:640px){${activeHeader}{display:flex!important;gap:8px!important;padding:6px 12px!important;}${activeHeader} [data-conversation-header-leading]{order:0!important;}${activeHeader}:has([data-conversation-header-leading] ${headerFilledSlot}) [class$="_titleCluster"]{padding-left:0!important;}${activeHeader} [class$="_titleCluster"]{order:1!important;}${activeHeader} :is([data-conversation-tabs],[role="tablist"]){order:2!important;}${activeHeader} [class$="_headerUtilities"]{order:3!important;margin-right:0!important;}${activeHeader} [data-conversation-header-corner]{order:4!important;}}`,
    `${activeWithTabs} [class$="_scroll"]:has(> [data-chat-flow]){padding-top:60px!important;}`,
    `${activeWithTabs} [data-conversation-content]:has([data-conversation-composer-overlay]){padding-top:52px!important;}`,
    `${activeWithTabs} [data-conversation-scroll]{scroll-padding-top:52px;}`,
    `${activeWithTabs} [data-conversation-scroll]::-webkit-scrollbar-track{margin-top:46px;}`,
    `${activeWithTabs} [data-open] [data-disclosure-header]{top:44px!important;}`,
    `${transcript}:not(:has([data-evimed-general-home])){background:${canvas}!important;}`,
    `${transcript}:not(:has([data-evimed-general-home])) > [data-conversation-scroll]{background:transparent!important;}`,
    `html body [data-conversation-content] [data-conversation-composer-overlay]:has(> [role="toolbar"] [class$="_searchInput"]){border:1px solid light-dark(rgb(255 255 255 / 86%),rgb(255 255 255 / 10%))!important;border-radius:16px!important;overflow:hidden;background:light-dark(rgb(255 255 255 / 72%),rgb(20 27 40 / 64%))!important;box-shadow:0 12px 32px -14px light-dark(rgb(15 23 42 / 12%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 6%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 92%),rgb(255 255 255 / 10%))!important;backdrop-filter:blur(18px) saturate(175%)!important;-webkit-backdrop-filter:blur(18px) saturate(175%)!important;}`,
    `html body [data-conversation-composer-overlay] > [role="toolbar"]:has([class$="_searchInput"]){background:light-dark(rgb(255 255 255 / 56%),rgb(22 28 38 / 60%))!important;border-bottom:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%))!important;}`,
    // Mask only the 16 px floor clearance beneath the pill card so scrolling messages refract directly through the glass composer.
    `${transcript} [data-composer-seat]{background:linear-gradient(to top,light-dark(#f3f6fc,var(--dsw-alias-bg-base,#0f1318)) 0px,light-dark(#f3f6fc,var(--dsw-alias-bg-base,#0f1318)) 18px,transparent 38px)!important;box-shadow:none!important;pointer-events:none;}`,
    `${transcript} [data-composer-seat] > *{pointer-events:auto;}`,
    `${activeTabs}{grid-column:2!important;grid-row:1!important;order:2!important;justify-self:center!important;align-self:center!important;display:inline-flex!important;width:fit-content!important;flex:none!important;align-items:center!important;gap:2px!important;margin:0!important;padding:2px!important;border-radius:999px!important;border:1px solid light-dark(rgb(255 255 255 / 78%),rgb(255 255 255 / 10%))!important;background:light-dark(rgb(255 255 255 / 52%),rgb(22 28 36 / 72%))!important;box-shadow:0 2px 8px -3px light-dark(rgb(15 23 42 / 8%),transparent),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),transparent),inset 0 1px 0 light-dark(rgb(255 255 255 / 82%),rgb(255 255 255 / 8%))!important;backdrop-filter:blur(14px) saturate(175%)!important;-webkit-backdrop-filter:blur(14px) saturate(175%)!important;}`,
    `${activeTabs} [role="tab"]{display:inline-flex!important;align-items:center!important;justify-content:center!important;height:24px!important;min-height:24px!important;padding:0 13px!important;margin:0!important;border-radius:999px!important;font-size:12.5px!important;line-height:18px!important;font-weight:500!important;color:var(--dsw-alias-label-secondary)!important;transition:background-color 140ms ease,color 140ms ease,box-shadow 140ms ease!important;}`,
    `${activeTabs} [role="tab"]::after{display:none!important;content:none!important;}`,
    `${activeTabs} [role="tab"]:not([aria-selected="true"]):hover{color:var(--dsw-alias-label-primary)!important;background:light-dark(rgb(255 255 255 / 45%),rgb(255 255 255 / 6%))!important;}`,
    `${activeTabs} [role="tab"][aria-selected="true"]{background:light-dark(#ffffff,rgb(42 54 78 / 88%))!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)!important;font-weight:600!important;box-shadow:0 1px 4px light-dark(rgb(15 23 42 / 10%),rgb(0 0 0 / 38%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 4%),rgb(255 255 255 / 10%))!important;}`,
    `html body [data-content-phase="active"] [data-chat-flow] [class$="_bubble"]{border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(125 211 252 / 20%))!important;border-radius:20px!important;padding:11px 18px!important;background:linear-gradient(145deg,light-dark(rgb(224 238 255 / 84%),rgb(30 52 88 / 64%)) 0%,light-dark(rgb(238 246 255 / 68%),rgb(22 36 62 / 56%)) 52%,light-dark(rgb(218 234 255 / 80%),rgb(28 46 78 / 62%)) 100%)!important;box-shadow:0 8px 24px -10px light-dark(rgb(10 93 193 / 15%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 14%),rgb(125 211 252 / 15%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(16px) saturate(185%)!important;-webkit-backdrop-filter:blur(16px) saturate(185%)!important;}`,
    `html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"],html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"].md-table-wide,html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"].md-table-wide:is(:hover,:focus-visible){box-sizing:border-box!important;width:100%!important;max-width:100%!important;margin:12px 0!important;padding:0!important;overflow-x:auto!important;overflow-y:hidden!important;overscroll-behavior-x:contain!important;border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 10%))!important;border-radius:14px!important;background:light-dark(rgb(255 255 255 / 68%),rgb(20 27 40 / 60%))!important;box-shadow:0 12px 30px -14px light-dark(rgb(15 23 42 / 12%),rgb(0 0 0 / 48%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 6%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 10%))!important;backdrop-filter:blur(16px) saturate(180%)!important;-webkit-backdrop-filter:blur(16px) saturate(180%)!important;}`,
    `html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table{width:max-content!important;min-width:100%!important;max-width:none!important;margin:0!important;border:0!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;border-collapse:separate!important;border-spacing:0!important;font-variant-numeric:tabular-nums!important;}`,
    `html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"][class*="_tableFill"] table{width:100%!important;}`,
    `html body [data-chat-flow-kind=assistant-step] table:not([class*="_tableScroll"] table){font-variant-numeric:tabular-nums!important;border-collapse:separate!important;border-spacing:0!important;border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 10%))!important;border-radius:14px!important;overflow:hidden!important;background:light-dark(rgb(255 255 255 / 68%),rgb(20 27 40 / 60%))!important;box-shadow:0 12px 30px -14px light-dark(rgb(15 23 42 / 12%),rgb(0 0 0 / 48%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 6%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 10%))!important;backdrop-filter:blur(16px) saturate(180%)!important;-webkit-backdrop-filter:blur(16px) saturate(180%)!important;}`,
    `html body [data-chat-flow-kind=assistant-step] table :is(th,td),html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th,td),html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th:first-child,td:first-child,th:last-child,td:last-child){padding:11px 16px!important;vertical-align:top!important;line-height:1.55!important;}`,
    `html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"][class*="_tableFill"] table :is(th,td){min-width:0!important;max-width:none!important;}`,
    `@media (max-width:640px){html body [data-chat-flow-kind=assistant-step] table :is(th,td),html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th,td),html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"] table :is(th:first-child,td:first-child,th:last-child,td:last-child){padding:9px 12px!important;}html body [data-chat-flow-kind=assistant-step] [class*="_tableScroll"]:not([class*="_tableFill"]) table :is(th,td){min-width:92px!important;}}`,
    `html body [data-chat-flow-kind=assistant-step] table th{background:light-dark(rgb(235 243 255 / 72%),rgb(30 41 59 / 56%))!important;border-top:none!important;border-bottom:1px solid light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 9%))!important;color:var(--dsw-alias-label-primary)!important;font-weight:600!important;text-align:start!important;}`,
    `html body [data-chat-flow-kind=assistant-step] table td{border-top:none!important;border-bottom:1px solid light-dark(rgb(15 23 42 / 5%),rgb(255 255 255 / 6%))!important;}`,
    `html body [data-chat-flow-kind=assistant-step] table tbody tr:last-child td{border-bottom:none!important;}`,
    `html body [data-chat-flow-kind=assistant-step] table thead tr:first-child th:first-child{border-top-left-radius:13px!important;}`,
    `html body [data-chat-flow-kind=assistant-step] table thead tr:first-child th:last-child{border-top-right-radius:13px!important;}`,
    `html body [data-chat-flow-kind=assistant-step] table tbody tr:hover{background:light-dark(rgb(10 93 193 / 4%),rgb(255 255 255 / 5%))!important;}`,
    `html body [data-chat-flow-kind=assistant-step] [class*="_compact"] [class*="_tableScroll"]{margin:4px 0!important;border-radius:10px!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;background:light-dark(rgb(255 255 255 / 48%),rgb(20 27 40 / 42%))!important;box-shadow:none!important;}`,
    `html body [data-chat-flow-kind=assistant-step] [class*="_compact"] [class*="_tableScroll"] table :is(th,td),html body [data-chat-flow-kind=assistant-step] [class*="_compact"] [class*="_tableScroll"] table :is(th:first-child,td:first-child,th:last-child,td:last-child){padding:6px 10px!important;min-width:0!important;max-width:none!important;font:inherit!important;}`,
    `html body [class$="_toBottom"]{border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 14%))!important;background:light-dark(rgb(255 255 255 / 72%),rgb(30 41 59 / 74%))!important;box-shadow:0 8px 22px -6px light-dark(rgb(15 23 42 / 18%),rgb(0 0 0 / 55%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(16px) saturate(185%)!important;-webkit-backdrop-filter:blur(16px) saturate(185%)!important;}`,
    `html body ${page} > [data-conversation-scroll]{padding-top:max(72px,calc(50dvh - 118px))!important;}`,
    `html body ${home} > div:has(> [class$="_stack"]){margin:0 0 28px!important;}`,
    `html body ${home} [class$="_heroWorkspaceRow"]{position:relative!important;z-index:1!important;margin:18px 0 0!important;}`,
    `html body ${card}{position:relative!important;z-index:4!important;display:grid!important;grid-template-columns:auto auto minmax(0,1fr) auto!important;column-gap:4px!important;row-gap:0!important;padding:16px 14px 10px 16px!important;min-height:108px!important;border:1px solid light-dark(rgb(255 255 255 / 84%),rgb(255 255 255 / 12%))!important;border-radius:24px!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 72%),rgb(42 54 78 / 50%)) 0%,light-dark(rgb(255 255 255 / 46%),rgb(20 27 40 / 46%)) 48%,light-dark(rgb(240 247 255 / 60%),rgb(28 38 58 / 54%)) 100%)!important;box-shadow:0 12px 32px -14px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(18px) saturate(180%)!important;-webkit-backdrop-filter:blur(18px) saturate(180%)!important;outline:1px solid transparent!important;outline-offset:0!important;transition:border-color 140ms ease,box-shadow 140ms ease,background 140ms ease!important;}`,
    `html body ${card}:hover{background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 84%),rgb(52 68 96 / 62%)) 0%,light-dark(rgb(255 255 255 / 60%),rgb(26 35 52 / 58%)) 48%,light-dark(rgb(242 248 255 / 72%),rgb(36 48 72 / 66%)) 100%)!important;}`,
    `html body [data-composer-card] :is(textarea,[contenteditable="true"],[contenteditable="plaintext-only"]):focus-visible{outline:none!important;}`,
    `html body [data-composer-card] [class$="_primary"]{border-radius:999px!important;background:linear-gradient(145deg,var(--dsw-specific-brand-ink,#0a5dc1),var(--dsw-alias-button-info-fill,#2563eb))!important;color:#ffffff!important;box-shadow:0 6px 16px -6px rgb(37 99 235 / 48%),inset 0 1px 0 rgb(255 255 255 / 34%)!important;}`,
    `html body ${card} [class$="_primary"]{border-radius:999px!important;background:var(--dsw-specific-brand-ink,#0a5dc1)!important;color:#ffffff!important;box-shadow:none!important;}`,
    `html body [data-content-phase="active"] [data-composer-card] [class$="_add"]{border-radius:999px!important;border:1px solid light-dark(rgb(255 255 255 / 72%),rgb(255 255 255 / 10%))!important;background:light-dark(rgb(255 255 255 / 58%),rgb(255 255 255 / 7%))!important;box-shadow:0 1px 3px rgb(15 23 42 / 6%),inset 0 1px 0 light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 10%))!important;}`,
    `html body [data-content-phase="active"] [data-composer-card] :is([data-slot="conversation.input.model"] button:not([role="dialog"] button):not([role="menuitemradio"]),[data-slot="conversation.input.left"] button:not([role="dialog"] button):not([data-evimed-tool-chip] button)){border-radius:999px!important;padding-inline:10px!important;transition:background-color 140ms ease,color 140ms ease;}`,
    `html body [data-content-phase="active"] [data-composer-card] :is([data-slot="conversation.input.model"] button:not([role="dialog"] button):not([role="menuitemradio"]),[data-slot="conversation.input.left"] button:not([role="dialog"] button):not([data-evimed-tool-chip] button)):hover{background:light-dark(rgb(255 255 255 / 66%),rgb(255 255 255 / 10%))!important;color:var(--dsw-alias-label-primary)!important;}`,
    `html body [data-content-phase="active"] [data-composer-card]{border:1px solid light-dark(rgb(255 255 255 / 90%),rgb(255 255 255 / 14%))!important;border-radius:24px!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 66%),rgb(42 54 78 / 56%)) 0%,light-dark(rgb(255 255 255 / 40%),rgb(20 27 40 / 50%)) 48%,light-dark(rgb(240 247 255 / 54%),rgb(28 38 58 / 60%)) 100%)!important;box-shadow:0 18px 42px -14px light-dark(rgb(15 23 42 / 16%),rgb(0 0 0 / 62%)),0 4px 12px -4px light-dark(rgb(15 23 42 / 7%),rgb(0 0 0 / 32%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 18%)),inset 1px 0 0 light-dark(rgb(255 255 255 / 68%),rgb(255 255 255 / 10%)),inset 0 -1px 0 light-dark(rgb(148 163 184 / 16%),rgb(0 0 0 / 30%))!important;backdrop-filter:blur(18px) saturate(195%) brightness(1.02)!important;-webkit-backdrop-filter:blur(18px) saturate(195%) brightness(1.02)!important;outline:1px solid transparent!important;outline-offset:0px!important;}`,
    `html body [data-content-phase="active"] [data-composer-card]:hover{border-color:light-dark(rgb(147 197 253 / 84%),rgb(125 211 252 / 34%))!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 78%),rgb(52 68 96 / 64%)) 0%,light-dark(rgb(255 255 255 / 54%),rgb(26 35 52 / 58%)) 48%,light-dark(rgb(242 248 255 / 66%),rgb(36 48 72 / 66%)) 100%)!important;}`,
    `html body [data-content-phase="active"] [data-composer-card]:focus-within{border-color:light-dark(rgb(147 197 253 / 92%),rgb(125 211 252 / 44%))!important;outline-color:light-dark(rgb(59 130 246 / 24%),rgb(125 211 252 / 28%))!important;box-shadow:0 18px 42px -12px light-dark(rgb(37 99 235 / 18%),rgb(0 0 0 / 68%)),0 4px 12px -4px light-dark(rgb(15 23 42 / 7%),rgb(0 0 0 / 34%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 22%),rgb(125 211 252 / 28%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 20%))!important;}`,
    `html body [class$="_rightbarCol"]{background:light-dark(rgb(255 255 255 / 68%),color-mix(in srgb,var(--dsw-alias-bg-layer-1,#161b22) 78%,transparent))!important;border-left:1px solid light-dark(rgb(255 255 255 / 80%),rgb(255 255 255 / 8%))!important;box-shadow:-1px 0 0 light-dark(rgb(15 23 42 / 6%),transparent)!important;backdrop-filter:blur(22px) saturate(175%)!important;-webkit-backdrop-filter:blur(22px) saturate(175%)!important;}`,
    // Host bootstrap also reaches already-built runtime clients, whose shell
    // stylesheet may predate the two-row home composer, thinking-level label and workflow popover.
    `html body ${card} > [data-input-scroll]{grid-column:1/-1!important;grid-row:3!important;margin:0 0 10px!important;max-height:min(144px,30dvh)!important;overflow-y:auto!important;overscroll-behavior:contain!important;}`,
    `html body ${card} [contenteditable][role="textbox"],html body ${card} [class$="_input"]{min-height:44px!important;line-height:24px!important;padding:2px 4px!important;}`,
    `html body ${card} [class$="_placeholder"]{inset:2px 4px!important;}`,
    `html body ${card} [class$="_tools"] > :is([class$="_add"],:has([class$="_add"])){grid-area:4/1!important;align-self:center!important;}`,
    `html body ${card} [data-slot="conversation.input.left"]{grid-area:4/2!important;display:flex!important;align-items:center!important;align-self:center!important;gap:4px!important;min-width:0!important;}`,
    `html body ${card} [class$="_modes"]{grid-area:4/3!important;align-self:center!important;justify-self:start!important;min-width:0!important;}`,
    `html body ${card} [class*="_trailing"]{grid-area:4/4!important;align-self:center!important;justify-self:end!important;display:flex!important;align-items:center!important;gap:6px!important;margin:0!important;}`,
    `html body ${card} [data-slot="conversation.input.model"]{--dsh-composer-model-icon-display:block!important;--dsh-composer-model-text-display:block!important;}`,
    `html body [data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"]{height:32px!important;padding:0 10px!important;gap:5px!important;border-radius:999px!important;color:var(--evimed-home-muted,var(--dsw-alias-label-secondary))!important;font-size:13px!important;line-height:20px!important;white-space:nowrap!important;}`,
    `html body [data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"]:hover:not(:disabled),html body [data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"][aria-expanded="true"]{background:light-dark(rgb(15 23 42 / 5.5%),rgb(255 255 255 / 8%))!important;color:var(--evimed-home-ink,var(--dsw-alias-label-primary))!important;}`,
    `html body [data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"] > svg:first-child{color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)!important;flex:none!important;}`,
    `html body [data-composer-card] [data-slot="conversation.input.model"] button[aria-haspopup="menu"] > span:nth-of-type(2){margin-left:-5px!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#7dd3fc)!important;font-weight:600!important;flex-shrink:0!important;}`,
    `html body [data-composer-card] [data-slot="conversation.input.model"] > div > div:has(> [role="menu"]){min-width:144px!important;padding:6px!important;border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(255 255 255 / 14%))!important;border-radius:14px!important;background:linear-gradient(155deg,light-dark(rgb(255 255 255 / 86%),rgb(34 45 66 / 86%)) 0%,light-dark(rgb(246 250 255 / 78%),rgb(20 27 40 / 82%)) 100%)!important;box-shadow:0 18px 40px -10px light-dark(rgb(15 23 42 / 18%),rgb(0 0 0 / 68%)),0 4px 12px -2px light-dark(rgb(15 23 42 / 6%),rgb(0 0 0 / 32%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(22px) saturate(190%)!important;-webkit-backdrop-filter:blur(22px) saturate(190%)!important;}`,
    `html body ${card} [data-slot="conversation.input.model"] > div > div:has(> [role="menu"]){top:calc(100% + 10px)!important;bottom:auto!important;}`,
    `html body [data-composer-card] [data-slot="conversation.input.model"] [role="menuitemradio"]{border-radius:9px!important;padding:6px 10px!important;font-size:13px!important;}`,
    `html body [data-composer-card] [data-slot="conversation.input.model"] [role="menuitemradio"][aria-checked="true"]{background:light-dark(rgb(10 93 193 / 8%),rgb(125 211 252 / 14%))!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)!important;font-weight:600!important;}`,
    `html body ${home} [data-evimed-blank-examples]{width:100%!important;display:flex!important;flex-wrap:wrap!important;justify-content:center!important;gap:10px!important;}`,
    `html body ${home} [data-evimed-blank-examples] > button{display:inline-flex!important;align-items:center!important;gap:8px!important;min-height:38px!important;padding:7px 15px!important;border:1px solid light-dark(rgb(255 255 255 / 86%),rgb(255 255 255 / 12%))!important;border-radius:999px!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 72%),rgb(42 54 78 / 50%)) 0%,light-dark(rgb(255 255 255 / 46%),rgb(20 27 40 / 44%)) 50%,light-dark(rgb(240 247 255 / 58%),rgb(28 38 58 / 54%)) 100%)!important;font-size:13.5px!important;line-height:20px!important;white-space:nowrap!important;box-shadow:0 6px 18px -8px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 95%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(16px) saturate(185%)!important;-webkit-backdrop-filter:blur(16px) saturate(185%)!important;}`,
    `html body ${home} [data-evimed-blank-examples] > button:is(:hover,:focus-visible){border-color:light-dark(rgb(147 197 253 / 88%),rgb(125 211 252 / 36%))!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 88%),rgb(52 68 96 / 64%)) 0%,light-dark(rgb(255 255 255 / 66%),rgb(26 35 52 / 58%)) 50%,light-dark(rgb(242 248 255 / 78%),rgb(36 48 72 / 68%)) 100%)!important;color:var(--evimed-home-ink)!important;box-shadow:0 8px 22px -8px light-dark(rgb(37 99 235 / 16%),rgb(0 0 0 / 58%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 14%),rgb(125 211 252 / 22%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 18%))!important;}`,
    `html body ${home} [data-evimed-hero-tools][data-evimed-general-home]{margin:0!important;gap:10px!important;}`,
    `html body ${home} [data-evimed-hero-tools][data-evimed-general-home]:empty{display:none!important;}`,
    `html body ${home} [data-evimed-hero-tools][data-evimed-general-home] [data-evimed-tool-starters] > button{min-height:38px!important;height:auto!important;max-width:100%!important;padding:7px 15px!important;border:1px solid light-dark(rgb(255 255 255 / 86%),rgb(255 255 255 / 12%))!important;border-radius:999px!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 72%),rgb(42 54 78 / 50%)) 0%,light-dark(rgb(255 255 255 / 46%),rgb(20 27 40 / 44%)) 50%,light-dark(rgb(240 247 255 / 58%),rgb(28 38 58 / 54%)) 100%)!important;color:var(--evimed-home-muted)!important;font:400 13.5px/20px var(--dsw-font-family,sans-serif)!important;box-shadow:0 6px 18px -8px light-dark(rgb(15 23 42 / 14%),rgb(0 0 0 / 52%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 7%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 95%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(16px) saturate(185%)!important;-webkit-backdrop-filter:blur(16px) saturate(185%)!important;}`,
    `html body ${home} [data-evimed-hero-tools][data-evimed-general-home] [data-evimed-tool-starters] > button:is(:hover,:focus-visible){border-color:light-dark(rgb(147 197 253 / 88%),rgb(125 211 252 / 36%))!important;background:linear-gradient(152deg,light-dark(rgb(255 255 255 / 88%),rgb(52 68 96 / 64%)) 0%,light-dark(rgb(255 255 255 / 66%),rgb(26 35 52 / 58%)) 50%,light-dark(rgb(242 248 255 / 78%),rgb(36 48 72 / 68%)) 100%)!important;color:var(--evimed-home-ink)!important;box-shadow:0 8px 22px -8px light-dark(rgb(37 99 235 / 16%),rgb(0 0 0 / 58%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 14%),rgb(125 211 252 / 22%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 18%))!important;}`,
    `html body [data-composer-card] [data-evimed-tool-chip]{height:30px!important;line-height:28px!important;padding:0 5px 0 11px!important;gap:4px!important;border-radius:999px!important;font-size:13px!important;font-weight:600!important;border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(125 211 252 / 34%))!important;background:linear-gradient(148deg,light-dark(rgb(224 239 255 / 78%),rgb(37 78 138 / 58%)) 0%,light-dark(rgb(244 249 255 / 60%),rgb(24 44 78 / 52%)) 52%,light-dark(rgb(218 235 255 / 74%),rgb(30 64 120 / 60%)) 100%)!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)!important;box-shadow:0 4px 14px -5px light-dark(rgb(10 93 193 / 22%),rgb(0 0 0 / 56%)),0 0 0 0.5px light-dark(rgb(37 99 235 / 18%),rgb(125 211 252 / 24%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 22%)),inset 0 -1px 0 light-dark(rgb(37 99 235 / 10%),rgb(0 0 0 / 26%))!important;backdrop-filter:blur(14px) saturate(185%)!important;-webkit-backdrop-filter:blur(14px) saturate(185%)!important;}`,
    `html body [data-composer-card] [data-evimed-tool-chip]:hover{border-color:light-dark(rgb(147 197 253 / 92%),rgb(125 211 252 / 48%))!important;background:linear-gradient(148deg,light-dark(rgb(216 235 255 / 88%),rgb(42 88 156 / 68%)) 0%,light-dark(rgb(240 247 255 / 72%),rgb(28 52 92 / 62%)) 52%,light-dark(rgb(210 231 255 / 84%),rgb(36 74 136 / 70%)) 100%)!important;}`,
    `html body [data-composer-card] [data-evimed-tool-chip] > button[data-evimed-chip-clear]{display:inline-flex!important;align-items:center!important;justify-content:center!important;width:20px!important;height:20px!important;padding:0!important;border-radius:999px!important;color:inherit!important;opacity:.72!important;}`,
    `html body [data-composer-card] [data-evimed-tool-chip] > button[data-evimed-chip-clear]:hover{background:light-dark(rgb(10 93 193 / 12%),rgb(125 211 252 / 20%))!important;opacity:1!important;}`,
    `@keyframes evimed-pending-reveal{from{opacity:0;pointer-events:none}to{opacity:1;pointer-events:auto}}`,
    `html body [data-evimed-pending-tool]{position:fixed!important;top:16px!important;left:50%!important;transform:translateX(-50%)!important;z-index:1050!important;display:inline-flex!important;align-items:center!important;margin:0!important;padding:6px 14px!important;border:1px solid light-dark(rgb(255 255 255 / 88%),rgb(255 255 255 / 12%))!important;border-radius:999px!important;background:light-dark(rgb(255 255 255 / 82%),rgb(22 30 44 / 84%))!important;box-shadow:0 10px 26px -10px light-dark(rgb(15 23 42 / 18%),rgb(0 0 0 / 60%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 96%),rgb(255 255 255 / 14%))!important;backdrop-filter:blur(18px) saturate(185%)!important;-webkit-backdrop-filter:blur(18px) saturate(185%)!important;opacity:0;pointer-events:none;animation:evimed-pending-reveal 180ms ease 450ms forwards;}`,
    `html body [data-evimed-workflow-picker]{position:relative!important;display:inline-flex!important;align-items:center!important;flex:0 0 auto!important;}`,
    `html body [data-evimed-workflow-trigger]{display:inline-flex!important;align-items:center!important;gap:6px!important;height:32px!important;padding:0 10px!important;border:1px solid transparent!important;border-radius:999px!important;background:transparent!important;color:var(--evimed-home-muted,var(--dsw-alias-label-secondary))!important;font:400 13.5px/20px var(--dsw-font-family,sans-serif)!important;white-space:nowrap!important;cursor:pointer!important;}`,
    `html body [data-evimed-workflow-trigger]:not(:disabled):is(:hover,:focus-visible){background:light-dark(rgb(15 23 42 / 5.5%),rgb(255 255 255 / 8%))!important;color:var(--evimed-home-ink,var(--dsw-alias-label-primary))!important;}`,
    `html body [data-evimed-workflow-trigger]:not(:disabled)[data-open]{border-color:light-dark(rgb(255 255 255 / 88%),rgb(125 211 252 / 28%))!important;background:linear-gradient(148deg,light-dark(rgb(224 239 255 / 72%),rgb(37 78 138 / 50%)) 0%,light-dark(rgb(242 248 255 / 56%),rgb(24 44 78 / 46%)) 100%)!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)!important;box-shadow:0 4px 12px -6px light-dark(rgb(10 93 193 / 18%),rgb(0 0 0 / 48%)),inset 0 1px 0 light-dark(rgb(255 255 255 / 94%),rgb(255 255 255 / 18%))!important;}`,
    `html body [data-evimed-home-workflows]{position:absolute!important;z-index:50!important;box-sizing:border-box!important;width:min(680px,calc(100vw - 24px))!important;overflow-y:auto!important;padding:10px 12px 8px!important;border:1px solid light-dark(rgb(255 255 255 / 92%),rgb(255 255 255 / 14%))!important;border-radius:18px!important;background:linear-gradient(155deg,light-dark(rgb(255 255 255 / 84%),rgb(34 45 66 / 84%)) 0%,light-dark(rgb(246 250 255 / 74%),rgb(20 27 40 / 78%)) 52%,light-dark(rgb(238 246 255 / 80%),rgb(26 36 56 / 84%)) 100%)!important;box-shadow:0 22px 48px -12px light-dark(rgb(15 23 42 / 20%),rgb(0 0 0 / 72%)),0 4px 14px -2px light-dark(rgb(15 23 42 / 7%),rgb(0 0 0 / 38%)),0 0 0 0.5px light-dark(rgb(15 23 42 / 7%),rgb(255 255 255 / 8%)),inset 0 1.5px 0 light-dark(rgb(255 255 255 / 98%),rgb(255 255 255 / 16%))!important;backdrop-filter:blur(24px) saturate(195%)!important;-webkit-backdrop-filter:blur(24px) saturate(195%)!important;}`,
    `html body [data-evimed-home-workflows]:not([data-portal]){max-height:min(440px,calc(100dvh - 120px))!important;}`,
    `html body [data-evimed-home-workflows][data-portal]{position:fixed!important;z-index:1100!important;margin:0!important;}`,
    `html body [data-evimed-home-workflows]:not([data-portal])[data-placement="below"]{top:calc(100% + 10px)!important;}`,
    `html body [data-evimed-home-workflows]:not([data-portal])[data-placement="above"]{bottom:calc(100% + 10px)!important;}`,
    `html body [data-evimed-workflow-groups]{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;column-gap:12px!important;row-gap:8px!important;}`,
    `html body [data-evimed-workflow-group]:nth-child(n+3){padding-top:8px!important;border-top:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))!important;}`,
    `html body [data-evimed-workflow-group]:nth-child(even){padding-left:12px!important;border-left:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))!important;}`,
    `html body [data-evimed-workflow-grid] > button{border:0!important;border-radius:10px!important;background:transparent!important;min-height:38px!important;padding:5px 8px!important;font-size:13px!important;}`,
    `html body [data-evimed-workflow-grid] > button:not(:disabled):is(:hover,:focus-visible){background:light-dark(rgb(10 93 193 / 8%),rgb(125 211 252 / 14%))!important;color:light-dark(var(--dsw-specific-brand-ink,#0a5dc1),#93c5fd)!important;}`,
    `@media (max-width:640px){html body [data-evimed-workflow-groups]{grid-template-columns:minmax(0,1fr)!important;row-gap:6px!important;}html body [data-evimed-workflow-group]:nth-child(even){padding-left:0!important;border-left:0!important;}html body [data-evimed-workflow-group] + [data-evimed-workflow-group]{padding-top:6px!important;border-top:1px solid light-dark(rgb(15 23 42 / 6%),rgb(255 255 255 / 8%))!important;}}`,
    `@media (max-width:540px){html body ${card}{padding:12px 12px 10px 14px!important;}html body ${card} [data-slot="conversation.input.model"]{--dsh-composer-model-icon-display:none!important;--dsh-composer-model-text-display:block!important;}}`,
    ...schedulePageStylesheet('html body ', '!important'),
    `@media (prefers-reduced-motion:reduce){html body ${card}{transition:none!important;}}`,
    `@media (forced-colors:active){html body [data-composer-card]:focus-within{outline:2px solid Highlight!important;outline-offset:2px!important;}}`,
  ].join('\n');
}

/** @param {any} target */
function installSurfaceThemeBootstrap(target) {
  const frame = target.__EVIMED_FRAME__;
  const doc = target.document;
  if (frame?.version !== 1 || Array.isArray(frame.off) && frame.off.includes('shell')
    || !doc?.head || typeof doc.createElement !== 'function') return;
  if (doc.querySelector('[data-evimed-surface-theme]')) return;
  const style = doc.createElement('style');
  style.setAttribute('data-evimed-surface-theme', '');
  style.textContent = surfaceThemeStylesheet();
  doc.head.appendChild(style);
}

/** Self-contained server-delivered surface theme override for the hosted runtime iframe. */
export function surfaceThemeBootstrapSource() {
  return `(() => {\n${[schedulePageStylesheet, surfaceThemeStylesheet, installSurfaceThemeBootstrap].map(part => part.toString()).join('\n')}\ntry { installSurfaceThemeBootstrap(globalThis); } catch { /* Optional surface styling never blocks frame startup. */ }\n})();`;
}

/**
 * The address a click on a link in an answer should open in the reader's own browser tab, or null when the click is the
 * kernel's to handle: only an external http(s) address -- an address on this page's own origin is a route of the application (a
 * file, an anchor) and stays the kernel's.
 *
 * @param {any} event A click.
 * @param {string} [origin] This page's origin.
 * @returns {string | null}
 */
export function answerLinkToOpen(event, origin) {
  const href = answerLinkClicked(event);
  if (!href) return null;
  if (origin && new URL(href).origin === origin) return null;
  return href;
}

/**
 * The 虚拟临床研究 result an answer's link names, or null: the application's own address for one tab of one study, and nothing
 * else. The origin must be the shell's (the one this frame is embedded by: what the control plane built the link from), the path
 * exactly `/app/virtual-research/:studyId/:tab` with the study id of the shape the application puts in an address and a tab of the
 * study page, and no fragment rides along. The one query a link may carry is `?object=<id>` on the comparison tab: which saved
 * comparison that tab opens on (2026-11-02), an id of the shape the application puts in an address. A link that is not exactly that is an
 * ordinary external link.
 *
 * @param {string} href @param {string | undefined} shellOrigin
 * @returns {{ studyId: string, tab: string, object?: string } | null}
 */
export function vcrResultOfLink(href, shellOrigin) {
  if (!shellOrigin) return null;
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.origin !== shellOrigin || url.hash || url.username || url.password) return null;
  const match = /^\/app\/virtual-research\/([A-Za-z0-9_-]{1,160})\/(overview|population|patients|comparator|trial|matching|data)$/.exec(url.pathname);
  if (!match) return null;
  if (!url.search) return { studyId: match[1], tab: match[2] };
  const object = match[2] === 'comparator' ? /^\?object=([A-Za-z0-9_-]{1,160})$/.exec(url.search) : null;
  return object ? { studyId: match[1], tab: match[2], object: object[1] } : null;
}

/**
 * @param {any} ctx Native Cordis client context.
 * @param {any} [_config]
 * @param {any} target Browser global, injectable by the contract suite.
 * @param {(id: string) => any} [_require] The loader's module resolver (React arrives through the kit).
 * @param {any} [kit] The frame kit (`runtimeUiKit.mjs`).
 */
export function apply(ctx, _config, target = globalThis, _require = undefined, kit = undefined) {
  // `__EVIMED_FRAME__` is the control plane's own bootstrap object, so its
  // presence — not the window's position — is what says this page is ours.
  // The guard used to also require `target.parent !== target`, which meant
  // that opening the frame's address in a tab got the kernel unbranded (its
  // whale mark, its `DeepSeek Harness` title, the swimming fish on an empty
  // conversation; 2026-09-16 review, §4.1 item 8). One condition, one
  // uncovered path.
  if (!kit || !kit.ours) return;
  const h = kit.h;

  if (h) {
    /** @param {{size?: number, className?: string}} props */
    const Mark = ({ size, className }) => {
      const px = Number(size) > 0 ? Number(size) : 24;
      // Theme injection can be disabled independently of the shell. Native
      // text remains legible in either scheme when the identity token is absent.
      const color = 'var(--dsw-specific-brand-ink, var(--dsw-alias-label-primary, currentColor))';
      return h('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 32 32', width: px, height: px,
        role: 'img', 'aria-label': 'EviMed', className: className || undefined },
      h('path', { style: { fill: color }, transform: 'translate(1 0)', d: evimedBrand().path }));
    };
    const Name = () => h('span', { style: { fontWeight: 600 } }, 'EviMed');
    /** @param {{className?: string}} props */
    const HeroMark = ({ className }) => h('span', { 'data-evimed-home-brand': '' },
      h('span', { 'data-evimed-home-brand-tile': '' }, h(Mark, { size: 36, className })),
      h('span', { 'data-evimed-home-wordmark': '' }, 'EviMed Science'),
      h('span', { 'data-evimed-home-greeting': '', role: 'heading', 'aria-level': 1 },
        target.__EVIMED_FRAME__?.displayName?.trim() ? `${target.__EVIMED_FRAME__.displayName.trim()}，我能帮你做些什么？` : '我能帮你做些什么？'));
    const Nothing = () => null;

    // A single slot renders its LOWEST-priority registration and refuses a
    // second one at the same priority. The kernel's own occupants register at
    // the default 0 — the workspace picker always, the official brand in an
    // official build — so ours sit below them and shadow rather than collide.
    // Registered at 0, the picker slot threw "already has a registration", and
    // that one throw failed the whole loader entry, bridge included: the frame
    // never bound its session (2026-09-09, first release of this file).
    const below = -1;
    kit.guarded('sidebar brand', () => {
      kit.occupy({ slot: 'sidebar.brand.mark', priority: below }, Mark);
      kit.occupy({ slot: 'sidebar.brand.name', priority: below }, Name);
    });
    kit.guarded('hero brand', () => kit.occupy({ slot: 'conversation.hero.brand.mark', priority: below }, HeroMark));
    // The left column, removed: occupying `sidebar` replaces the column's
    // content, and the stylesheet removes its width. The frame's own room
    // arithmetic still counts the column, though — expanded it is 280 px of
    // the width the right column is weighed against, and with it counted the
    // right column refuses to open below a 980 px frame and sits narrower
    // above. So the column is also told it is collapsed (a 56 px rail in that
    // arithmetic) whenever it says it is not: `ctx.layout.toggleSidebar()` is
    // the layout's own public switch, and the owner props say which way it
    // stands, so this never toggles it open.
    /** @type {any} */
    let layout = null;
    kit.withServices(['layout'], (/** @type {any} */ scope) => { layout = scope.layout; });
    /** @param {{ collapsed?: boolean }} props */
    const LeftColumn = ({ collapsed }) => {
      kit.react.useEffect(() => {
        if (collapsed !== false || !layout || typeof layout.toggleSidebar !== 'function') return;
        try { layout.toggleSidebar(); } catch { /* the column keeps its width; only the room arithmetic suffers */ }
      }, [collapsed]);
      return null;
    };
    kit.guarded('sidebar column', () => kit.occupy({ slot: 'sidebar', priority: below }, kit.react ? LeftColumn : Nothing));
    // The picker is a popup the chip opens; an occupant that renders nothing
    // removes the choice (the chip itself is hidden by the stylesheet).
    kit.guarded('workspace picker', () => kit.occupy({ slot: 'conversation.hero.workspace', priority: below }, Nothing));
    // The draft's attachment strip (`conversation.input.attachments`) is the
    // kernel's own again: it was occupied by nothing here while uploads were
    // refused, and with them allowed it hid every attached file — the upload
    // landed and the composer showed nothing, nor sent (2026-09-22).
  }

  const doc = target.document;
  if (doc && typeof doc.createElement === 'function' && doc.head) {
    // The document's own name and icon.
    //
    // Invisible inside an iframe — the shell's frame carries its own accessible
    // name — and the whole page when the address is opened directly, where the
    // tab read `DeepSeek Harness` under a whale favicon. The kernel's packages
    // are MIT and its brand package documents exactly this substitution;
    // DeepSeek's platform terms §5.2 forbid using their marks without
    // permission and impose no attribution duty, so carrying their mark is the
    // wrong default rather than the polite one.
    try {
      doc.title = 'EviMed 对话';
      const icon = doc.querySelector('link[rel~="icon"]') ?? doc.createElement('link');
      icon.setAttribute('rel', 'icon');
      icon.setAttribute('type', 'image/svg+xml');
      icon.setAttribute('href', evimedFavicon());
      if (!icon.parentNode) doc.head.appendChild(icon);
    } catch { /* a document that refuses either is still a working conversation */ }

    const style = doc.createElement('style');
    style.setAttribute('data-evimed-shell', '');
    style.setAttribute('data-evimed-kernel', String(kit.vocabulary?.kernelPin ?? ''));
    style.textContent = shellStylesheet(String(kit.vocabulary?.kernelPin ?? ''), target.__EVIMED_FRAME__?.operator === true, kit.vocabulary?.themeTokens);
    doc.head.appendChild(style);
    ctx.effect(() => () => { style.remove(); }, 'evimed-shell: stylesheet');
  }

  // A link in an answer opens in the reader's own browser tab (owner, 2026-10-27), as the 依据 popover's and the reply check's
  // already do. The kernel's chat decides this itself: ui-chat 0.2.1-rc.2 keeps a `linkOpening` preference (`sidebar` |
  // `new-tab`, default `sidebar`) in its `ui-chat` settings namespace, and on `sidebar` a plain click opens the sidebar
  // browser. Since 2026-10-28 the hosted profile sets `ui-chat` to `linkOpening: new-tab` (and `transcriptView: standard`),
  // and the proxy lets the page read that one namespace (`RUNTIME_UI_READABLE_SETTINGS`, writes still refused). The new-tab
  // half was not observable on a kernel without the hosted managed browser, so this capture listener stays as the narrow
  // adapter: on the document, so it runs before the chat's own delegated handler, answering only what `answerLinkToOpen`
  // selects. Delete it and the function above once a hosted kernel shows the preference opening answer links in a new tab.
  if (doc && typeof doc.addEventListener === 'function' && typeof target.open === 'function') {
    /** @param {any} event */
    const openAnswerLink = (event) => {
      const clicked = answerLinkClicked(event);
      if (!clicked) return;
      // A link to a result page of the application itself (the entry a research tool's answer carries) is the shell's to open, in
      // place, through the bridge's closed `open-vcr-result`; with no bridge to carry it the link opens in the reader's own tab as any other.
      const result = vcrResultOfLink(clicked, target.__EVIMED_FRAME__?.shellOrigin);
      if (result && kit.hub?.send('open-vcr-result', result)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const href = answerLinkToOpen(event, target.location?.origin);
      if (!href) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      target.open(href, '_blank', 'noopener,noreferrer');
    };
    doc.addEventListener('click', openAnswerLink, true);
    ctx.effect(() => () => { doc.removeEventListener('click', openAnswerLink, true); }, 'evimed-shell: answer links');
  }
}

/** The body as the socket's build composes it: its helpers, then `apply`. */
export const BODY = Object.freeze({ name: 'shell', inject, parts: Object.freeze([evimedBrand, evimedFavicon, schedulePageStylesheet, shellStylesheet, answerLinkClicked, answerLinkToOpen, vcrResultOfLink, apply]) });
