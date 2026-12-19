/**
 * The research tools, offered where the typing happens: a chip in the
 * composer's own toolbar for the one you picked (from the picker, or with `/工具`),
 * its example questions under the headline while the conversation is still
 * blank, a `/工具` command in the kernel's own slash menu, and `@` references to
 * the researcher's knowledge base.
 *
 * The blank conversation is the kernel's own: a headline and one composer, as
 * in DeepSeek, ChatGPT, Claude and Gemini. It carried a grid of eight tool
 * cards until 2026-09-22, then a page for the chosen tool — its summary,
 * outputs, limits and starters above the composer — until later that day,
 * when the owner saw it on a wide screen: the page had no width of its own,
 * so it stretched the hero and the composer under it to the frame's edge
 * (「首页进去的输入框那么宽」, 「对话框上边一堆啥排版都是」). ChatGPT, Claude
 * and Gemini show a chosen tool or mode as a chip attached to the composer
 * and nothing more; the tool's description stays on the page it was chosen
 * from. So: a chip, the starters as small pills while there is nothing to
 * read yet, and the composer keeps the kernel's own width.
 *
 * Where the chip sits (E-17, 2026-10-08). It stood in the row under the
 * composer card, after the kernel's session statistics, with the two modules'
 * options as native selects beside it; on 2026-10-08 the owner saw that row
 * and said everything was 「堆到了最底下」 with 「一点没有底部的空白」: the
 * kernel gives that row 4 px above the window's edge, and a select is as wide
 * as its longest option. The chip is now in the toolbar inside the card
 * (`conversation.input.left`, after the paperclip), as ChatGPT keeps a chosen
 * tool, with its one-click 「×」; the two modules' options are the chip's own
 * menu, which opens upward, and the chip names an option only when it is not
 * at its default (「虚拟临床研究 · 队列」). Nothing of ours is under the card.
 *
 * The blank conversation. The toolbar's seats render when the composer has a
 * session (`conversation.input.left` needs one), and a conversation the shell
 * has created has its session from the first moment — measured on a booted
 * 0.1.7-rc.2: the blank hero composer carries the paperclip and the chip in its
 * toolbar, and a chip in the hero seat as well made two. So the chip is in the
 * toolbar from the start, as it stays once the conversation has begun (it does
 * not jump), and the hero seat carries it only for a composer with no toolbar —
 * a frame that has no session yet — together with the starters, which are the
 * hero's alone.
 *
 * Hidden knowledge, read off the pinned 0.1.5-rc.2 client:
 *
 *  - `ctx.commandUi.register({ name, description, available, ui })`
 *    (`dsh-client-ui-commands`) adds a client-owned slash command. A
 *    `popupSelect` opens the kernel's own searchable popup; its rows are a
 *    label and one line of detail, filtered by substring over both — so the
 *    category and the one-line summary go in the detail, and typing 「证据」
 *    finds rows by them. How long a tool usually takes is said where it is chosen —
 *    on the picker's rows and under a chosen tool's starters (W4-14 / UX-2, 2026-12-11) —
 *    and nowhere after (整改方案 §5.3). A contribution
 *    whose name collides with a host command fails loud at candidate synthesis
 *    and takes the whole menu with it; host commands are ASCII identifiers, and
 *    this one's name is not.
 *  - `conversation.input.left` is a list seat in the toolbar inside the card,
 *    after the kernel's own `+` and our paperclip. Its container is a flex
 *    item that may shrink (`min-width: 0`) in a row that WRAPS and measures
 *    its children's natural widths (`observeControlRow`: it collapses the model
 *    name to an icon when they do not fit on a line, and the row wraps only
 *    when even that does not help). A chip as wide as its label would wrap the
 *    toolbar at 390 px, so its width is held to what is left of the row: the
 *    row is a size container (`container-type: inline-size`), and the chip's
 *    `max-width` is a function of `100cqw`.
 *  - `conversation.composer.dock`, directly under the card, is the kernel's
 *    (session statistics, the context ring) and is not ours.
 *  - `ctx.inputTriggers.registerSource({ trigger: '@', … })` adds a group to
 *    the `@` menu. A pick inserts a reference chip; `codec.serialize` is what
 *    the model receives for it at send time. The page cannot read the
 *    control plane's source list, so the candidates are asked of the shell
 *    (`kb-query` → `kb-result`), which answers from the sources this project
 *    already parsed.
 *
 * A 循证 GEO conversation (bound to any of the module's capabilities) reads
 * 「循证 GEO」 on its chip whether or not the catalogue lists the capability —
 * the module hides them from the picker — and, once the shell has found the
 * GEO project this conversation belongs to (`geo`), carries two optional
 * settings in the chip's menu, 覆盖周期 and AI 引擎, which report a change back
 * (`geo-options`) for the shell to write to the project; its starters are the
 * module's single steps, a short name on each pill and a whole sentence into
 * the composer, never sent. The composer bar itself has no seat on the blank
 * conversation (`conversation.input.left` renders only with a session), so the
 * chip and its menu sit in the hero seat there, and in the toolbar once the
 * conversation has started.
 *
 * A 虚拟临床研究 conversation reads 「虚拟临床研究」 on its chip the same way and, once
 * the shell has found the study this conversation belongs to (`vcr`), carries
 * two optional settings in the chip's menu — 起点 (自动 / 队列 / 患者 / 对照 / 试验)
 * and 预期用途 (默认「探索」) — which report a change back (`vcr-options`) for
 * the shell to write to the study, and six single-task starters: a short name
 * on each pill and a whole sentence into the composer, never sent. There is
 * no form; anything the reader does not say the platform sets (plan §9.3).
 *
 * Picking a tool binds this conversation to it through the shell
 * (`bind-capability`), which is the control plane's own deterministic route —
 * the same one the capabilities page has always used. It no longer writes
 * 「请以「X」能力完成以下任务：」 into the draft: that prefix became the
 * conversation's title, and the router re-decided the capability anyway with a
 * classifier the researcher had already answered for.
 *
 * @module @evimed/harness-port/runtime-ui-commands
 */

import { mainViewSession } from './runtimeUiKit.mjs';
import { frameStyles } from './runtimeUiStyles.mjs';

/** Services this body needs outright. */
export const inject = ['slots', 'sessions', 'conversation'];

/**
 * The slash popup's rows: every public tool a researcher picks from, in
 * catalogue order (which is by category), the category first in the detail
 * line. A tool its own module opens (`listed: false`, the 「循证 GEO」
 * capabilities) stays in the catalogue for its chip and is not a row here;
 * `hidden` names any other tool entered elsewhere.
 * @param {any[]} capabilities the frame's validated catalogue
 * @param {readonly string[]} [hidden]
 * @returns {{ id: string, label: string, detail: string }[]}
 */
export function capabilityOptions(capabilities, hidden = []) {
  return (Array.isArray(capabilities) ? capabilities : [])
    .filter((entry) => entry && !entry.internal && entry.listed !== false && entry.id && entry.title && !hidden.includes(entry.id))
    .map((entry) => ({
      id: String(entry.id),
      label: String(entry.title),
      detail: [entry.category, entry.summary].filter((part) => typeof part === 'string' && part).join(' · '),
    }));
}

/**
 * The tool this conversation runs, as the chip and the starters read it: its
 * name, three questions to start from and the facts drawn under them
 * (`toolFactLines`: what it needs, how long it usually takes, its first known
 * limit — one line each, a label and never a gate). Outputs and the other limits
 * stay one step away, in the picker row's description.
 *
 * A conversation bound to one of 循证 GEO's capabilities reads 「循证 GEO」
 * whichever of them it is, and whether or not the catalogue lists it: the
 * module hides its capabilities from the picker with a display flag, and the
 * chip must still say what the conversation runs.
 * @param {any[]} capabilities @param {unknown} id
 * @param {{ title?: string, capabilities?: readonly string[] } | null |
 *   readonly ({ title?: string, capabilities?: readonly string[], geo?: boolean, vcr?: boolean } | null)[]} [modules]
 *   the vocabulary's module entries (GEO's, 虚拟临床研究's); one entry is accepted
 *   as itself, because that is what every caller passed before the second
 *   module existed.
 */
export function toolPageModel(capabilities, id, modules = null) {
  const key = String(id ?? '');
  const entries = Array.isArray(modules) ? modules : [modules];
  for (const entry of entries) {
    if (!entry || typeof entry.title !== 'string' || !Array.isArray(entry.capabilities)) continue;
    if (!entry.capabilities.includes(key)) continue;
    // `geo: true` and `vcr: true` are what draw a module's composer controls,
    // so each is the entry's to claim rather than this function's to assume: a
    // module with neither is only a chip.
    return { id: key, title: entry.title, category: '', summary: '', outputs: [], limits: [], materials: '', materialsRequired: false, starters: [],
      geo: entry.geo === true, vcr: entry.vcr === true, module: true };
  }
  const entry = (Array.isArray(capabilities) ? capabilities : []).find((candidate) => candidate && candidate.id === key && !candidate.internal);
  if (!entry) return null;
  return {
    id: entry.id,
    title: String(entry.title),
    category: String(entry.category || ''),
    summary: String(entry.summary || ''),
    outputs: Array.isArray(entry.outputs) ? entry.outputs : [],
    limits: Array.isArray(entry.limits) ? entry.limits : [],
    materials: typeof entry.materials === 'string' ? entry.materials : '',
    materialsRequired: entry.materialsRequired === true,
    minutes: Array.isArray(entry.minutes) && entry.minutes.length === 2 ? entry.minutes : null,
    availability: entry.availability && typeof entry.availability.text === 'string' ? entry.availability : null,
    starters: Array.isArray(entry.starters) ? entry.starters : [],
  };
}

/**
 * How long a tool usually takes, in the researcher's words: 「通常需要 20–40 分钟」, or nothing when the card has no range.
 * @param {unknown} minutes @returns {string}
 */
export function toolDurationText(minutes) {
  if (!Array.isArray(minutes) || minutes.length !== 2) return '';
  const [low, high] = minutes.map(Number);
  if (!Number.isInteger(low) || !Number.isInteger(high) || low <= 0 || high < low) return '';
  return low === high ? `通常需要约 ${low} 分钟` : `通常需要 ${low}–${high} 分钟`;
}

/**
 * The lines drawn under a chosen tool's starters (W4-14 / UX-2 / UX-3, updated 2026-12-19 per owner ruling):
 * when its engine cannot run now, what it produces (up to 3 outputs), what it needs, how long it usually takes,
 * and its first known limit. A line for a fact the card has, none for one it lacks; each a plain sentence for
 * the reader and none a gate — Send stays enabled.
 * @param {{ outputs?: readonly string[], materials?: string, minutes?: unknown, limits?: readonly string[], availability?: { text?: string } | null } | null} model
 * @returns {string[]}
 */
export function toolFactLines(model) {
  if (!model) return [];
  const lines = [];
  if (typeof model.availability?.text === 'string' && model.availability.text) lines.push(model.availability.text);
  const outputs = Array.isArray(model.outputs)
    ? model.outputs.filter((entry) => typeof entry === 'string' && entry.trim()).map((entry) => entry.trim()).slice(0, 3)
    : [];
  if (outputs.length) lines.push(`将得到：${outputs.join('、')}`);
  if (typeof model.materials === 'string' && model.materials.trim()) lines.push(`需要：${model.materials.trim()}`);
  const duration = toolDurationText(model.minutes);
  if (duration) lines.push(duration);
  const limit = Array.isArray(model.limits) ? model.limits.find((entry) => typeof entry === 'string' && entry.trim()) : '';
  if (limit) lines.push(String(limit).trim());
  return lines;
}

/**
 * What a picker row says beyond the tool's name (owner 2026-12-19): when a tool genuinely requires uploading
 * material first (`materialsRequired === true`, structured data — never inferred from free text), lead with
 * 「需先上传」 before duration and summary so single-line ellipsis never clips the prerequisite. Said to a
 * screen reader as the button's description (UX-20).
 * @param {{ summary?: string, minutes?: unknown, materials?: string, materialsRequired?: boolean }} entry @returns {string}
 */
export function toolRowDescription(entry) {
  const duration = toolDurationText(entry?.minutes);
  return [
    entry?.materialsRequired === true ? '需先上传' : '',
    duration ? duration.replace('通常需要', '约') : '',
    typeof entry?.summary === 'string' ? entry.summary.trim() : '',
  ].filter(Boolean).join(' · ');
}

/**
 * The chip's × label (UX-12): on a blank conversation it removes the tool; on one that already ran it opens a new
 * conversation, because a binding is fixed once the conversation has run something, and says so.
 * @param {string} title @param {boolean} blank @returns {string}
 */
export function chipClearLabel(title, blank) {
  return blank ? `不用“${title}”` : `不用“${title}”，新开对话`;
}

/**
 * Whether a pick needs the shell at all (2026-12-12). A pick of what is already shown and confirmed, or of what is already
 * waiting for its confirmation, changes nothing: the second click is not a second write. A pick after a failure always asks
 * again, because the failure is what the person is retrying.
 * @param {{ confirmed: string | null, pending: string | null, failed: string | null }} state
 *   `pending` and `failed` use `'__clear__'` for a removal, as the frame keeps them.
 * @param {string | null} id the pick; null removes the tool
 * @returns {boolean}
 */
export function pickNeedsShell(state, id) {
  const wanted = id ?? '__clear__';
  if (state.pending === wanted) return false;
  if (!state.pending && !state.failed && state.confirmed === id) return false;
  return true;
}

/**
 * The lines at the foot of the open picker: what happens without a pick, what a pick costs on a conversation that already
 * ran (a new conversation, the typed text carried), and that a list read only in part says nothing about which tools can run
 * now. Unknown is said as unknown; nothing here is a gate.
 * @param {{ blank: boolean, catalogue?: unknown, availabilityKnown?: boolean }} state
 * @returns {string[]}
 */
export function pickerFootnotes({ blank, catalogue, availabilityKnown }) {
  const lines = ['也可以直接提问，会自动选用合适的科研工具'];
  if (!blank) lines.push('这段对话已开始，选用后会新开一段对话，输入框里的文字会一起带过去');
  if (catalogue === 'partial' || availabilityKnown === false) lines.push('部分工具的可用状态暂未读到，仍可选用；不可用时会提示并保留原来的选择');
  return lines;
}

/**
 * Where focus goes in the open picker for a key (2026-12-12): the arrows move through the rows and wrap, Home and End go to
 * the ends, Tab and Shift+Tab stay inside the dialog. Any other key is not the picker's (null).
 * @param {{ key: string, shiftKey?: boolean }} event @param {number} index the focused row, -1 for none @param {number} count
 * @returns {number | null}
 */
export function pickerFocusIndex(event, index, count) {
  if (!(count > 0)) return null;
  const forward = (/** @type {number} */ by) => ((index < 0 ? (by > 0 ? -1 : 0) : index) + by + count) % count;
  switch (event.key) {
    case 'ArrowDown': case 'ArrowRight': return forward(1);
    case 'ArrowUp': case 'ArrowLeft': return forward(-1);
    case 'Home': return 0;
    case 'End': return count - 1;
    case 'Tab': return forward(event.shiftKey ? -1 : 1);
    default: return null;
  }
}

/**
 * The `@` menu's knowledge-base rows, from the shell's answer.
 * @param {any} result the shell's `kb-result`
 * @returns {{ name: string, description?: string, icon: 'file', value: string }[]}
 */
export function knowledgeCandidates(result) {
  if (!result || result.ok === false || !Array.isArray(result.items)) return [];
  return result.items
    .filter((/** @type {any} */ item) => item && typeof item.id === 'string' && /^src_[A-Za-z0-9_-]{1,120}$/.test(item.id))
    .map((/** @type {any} */ item) => {
      const title = String(item.title || item.id).slice(0, 200);
      return {
        name: title,
        ...(item.detail ? { description: String(item.detail).slice(0, 200) } : {}),
        icon: /** @type {'file'} */ ('file'),
        value: JSON.stringify({ id: item.id, title }),
      };
    });
}

/**
 * A knowledge reference as the chip carries it (`ref`), read back.
 * @param {unknown} ref
 * @returns {{ id: string, title: string } | null}
 */
export function knowledgeReference(ref) {
  try {
    const value = JSON.parse(String(ref));
    return value && typeof value.id === 'string' && /^src_[A-Za-z0-9_-]{1,120}$/.test(value.id)
      ? { id: value.id, title: typeof value.title === 'string' && value.title ? value.title : value.id }
      : null;
  } catch {
    return null;
  }
}

/**
 * The sent message keeps the source title. Identifiers and read paths reach the
 * model through the saved session scope and its control-plane context note.
 * @param {unknown} ref @param {string} _knowledgeDir
 * @returns {string}
 */
export function knowledgeSerialization(ref, _knowledgeDir) {
  const reference = knowledgeReference(ref);
  if (!reference) throw new Error('知识库引用无法识别');
  return `“${reference.title}”`;
}

/**
 * What a module's chip says beyond its name: nothing while every setting is at
 * its default, the one setting that is not (「队列」, 「180 天」, 「3 个引擎」), and
 * 「2 项设置」 when both are — so the chip stays short and a reader still sees
 * that this conversation is not on the defaults.
 *
 * The defaults are the platform's (`FRAME_VOCABULARY.chipDefaults`, from the
 * domain); a setting the reader may not change is never named, because it is
 * not the reader's.
 * @param {{ geo?: boolean, vcr?: boolean } | null} model
 * @param {any} geoOptions the shell's `geo` message
 * @param {any} vcrOptions the shell's `vcr` message
 * @param {{ geo?: { coverageDays?: number, engines?: readonly string[] }, vcr?: { start?: string, intendedUse?: string } }} [defaults]
 * @returns {string}
 */
export function chipSuffix(model, geoOptions, vcrOptions, defaults = {}) {
  if (!model) return '';
  /** @type {string[]} */
  const changed = [];
  /** @param {unknown} list @param {unknown} id */
  const labelOf = (list, id) => {
    const hit = (Array.isArray(list) ? list : []).find((/** @type {any} */ choice) => choice && choice.id === id);
    return hit ? String(hit.label) : '';
  };
  if (model.vcr && vcrOptions && vcrOptions.controls) {
    const base = defaults.vcr ?? {};
    const mayStart = Array.isArray(vcrOptions.startOptions) && vcrOptions.startOptions.length > 0;
    if (mayStart && base.start && vcrOptions.start && vcrOptions.start !== base.start) changed.push(labelOf(vcrOptions.startOptions, vcrOptions.start));
    if (vcrOptions.canSetUse && base.intendedUse && vcrOptions.intendedUse && vcrOptions.intendedUse !== base.intendedUse) changed.push(labelOf(vcrOptions.useOptions, vcrOptions.intendedUse));
  } else if (model.geo && geoOptions && geoOptions.controls) {
    const base = defaults.geo ?? {};
    if (base.coverageDays && Number.isInteger(geoOptions.coverageDays) && geoOptions.coverageDays !== base.coverageDays) changed.push(`${geoOptions.coverageDays} 天`);
    const engines = Array.isArray(geoOptions.engines) ? geoOptions.engines : [];
    const standard = Array.isArray(base.engines) ? base.engines : [];
    if (standard.length && engines.length && (engines.length !== standard.length || engines.some((/** @type {string} */ engine) => !standard.includes(engine)))) changed.push(`${engines.length} 个引擎`);
  }
  const named = changed.filter(Boolean);
  if (!named.length) return '';
  return named.length === 1 ? named[0] : `${named.length} 项设置`;
}

/**
 * @param {any} ctx Native Cordis client context.
 * @param {any} [_config]
 * @param {any} target Browser global.
 * @param {(id: string) => any} [_require]
 * @param {any} [kit] The frame kit.
 */
export function apply(ctx, _config, target = globalThis, _require = undefined, kit = undefined) {
  if (!kit || !kit.ours || !kit.h) return;
  const h = kit.h;
  const React = kit.react;
  // Portal floating menus onto `document.body` so scroll containers and the
  // composer card's `backdrop-filter` never clip or suppress frosted glass.
  const createPortal = typeof kit.portal === 'function' ? kit.portal : null;
  const { text: textStyle, textButton } = frameStyles();
  const catalogue = kit.frame.capabilities.filter((/** @type {any} */ entry) => !entry.internal);
  /** @type {{ label: string, draft: string }[]} */
  const blankExamples = (Array.isArray(kit.vocabulary?.blankExamples) ? kit.vocabulary.blankExamples : [])
    .filter((/** @type {any} */ example) => example && typeof example.label === 'string' && example.label && typeof example.draft === 'string' && example.draft)
    .slice(0, 6);
  const knowledgeDir = String(kit.vocabulary?.knowledgeDir || '.evimed-knowledge');
  /** @type {{ title: string, capabilities: readonly string[], geo?: boolean } | null} */
  const geo = kit.vocabulary?.geo && Array.isArray(kit.vocabulary.geo.capabilities)
    ? { ...kit.vocabulary.geo, geo: true } : null;
  /** @type {{ title: string, capabilities: readonly string[], vcr?: boolean } | null} */
  const vcr = kit.vocabulary?.vcr && Array.isArray(kit.vocabulary.vcr.capabilities)
    ? { ...kit.vocabulary.vcr, vcr: true } : null;
  // Hidden from `/工具` for the same reason in both cases: a module's
  // capabilities are entered from its own sidebar row, never picked here.
  const geoIds = [...(geo ? geo.capabilities : []), ...(vcr ? vcr.capabilities : [])];
  /** @param {string | null} id */
  const modelOf = (id) => (id ? toolPageModel(catalogue, id, [geo, vcr]) : null);

  // Which tool this conversation runs. Only the control plane's confirmation
  // may change it: a pending selection must never look like a bound tool.
  /** @type {{ id: string | null }} */
  const tool = { id: null };
  /** @type {{ id: string | null }} */
  const pendingTool = { id: null };
  /** @type {Set<() => void>} */
  const toolListeners = new Set();
  /** @param {string | null} id */
  const setTool = (id) => {
    if (tool.id === id) return;
    tool.id = id;
    for (const listener of [...toolListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  };
  // The native prompt route does not wait for a separate control-plane binding.
  // Guard the composer's actual submit gestures until the shell answers. The
  // listener survives a replaced card and never changes another owner's inert state.
  /** @param {any} event */
  const guardPendingSend = (event) => {
    const node = event.target;
    if (!pendingTool.id || !node?.closest?.('[data-composer-card]')) return;
    if (event.type === 'click') {
      // The pinned InputBar marks the send/queue/steer action aria-busy. Its
      // stop variant (which shares the primary class) draws a square instead.
      const primary = node.closest('button[class$="_primary"][aria-busy]');
      if (!primary || primary.querySelector('svg rect')) return;
    } else {
      const editor = node.closest('[data-input-scroll] [contenteditable="true"], [data-input-scroll] textarea');
      if (!editor || event.key !== 'Enter' || event.shiftKey || event.altKey || event.getModifierState?.('AltGraph')
        || (event.ctrlKey && event.metaKey) || event.repeat || event.isComposing || event.keyCode === 229
        || editor.hasAttribute('data-composer-composing')) return;
    }
    event.preventDefault(); event.stopImmediatePropagation();
    // A send that was held is said, once, where the pending notice is: a silent dead Send key is not predictable.
    setHeldSend(true);
  };
  /** Whether a send was held while the pick waited for the shell. @type {{ held: boolean }} */
  const heldSend = { held: false };
  /** @param {boolean} held */
  const setHeldSend = (held) => {
    if (heldSend.held === held) return;
    heldSend.held = held;
    for (const listener of [...toolListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  };
  const guardEvents = ['click', 'keydown'];
  const setSendGuard = (/** @type {boolean} */ enabled) => {
    for (const name of guardEvents) {
      if (enabled) target.document?.addEventListener?.(name, guardPendingSend, true);
      else target.document?.removeEventListener?.(name, guardPendingSend, true);
    }
  };
  const setPendingTool = (/** @type {string | null} */ id) => {
    if (pendingTool.id === id) return;
    pendingTool.id = id;
    setSendGuard(Boolean(id));
    if (!id) heldSend.held = false;
    for (const listener of [...toolListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  };
  const usePendingTool = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { toolListeners.add(listener); return () => { toolListeners.delete(listener); }; },
    () => pendingTool.id, () => pendingTool.id,
  );
  // UX-6 (2026-12-11), graded optimism: choosing a tool is reversible and nearly always succeeds, so the chip and its starters
  // show at once from the pick (`shownTool`); sending is not reversible (the binding decides the route), so the send stays held
  // until the shell confirms — but for at most PENDING_TOOL_DEADLINE_MS. Past it the pick is undone, the last confirmed tool is
  // back, and the person is told, with a way to try again. The binding write is idempotent (same body, same binding).
  const PENDING_TOOL_DEADLINE_MS = 10_000;
  /** The pick that did not come back in time (`'__clear__'` for a removal), or null. @type {{ id: string | null }} */
  const failedPick = { id: null };
  /** Whether the shell could not read which tool this conversation runs (UX-8): the picker is then no answer. @type {{ unknown: boolean }} */
  const toolUnknown = { unknown: false };
  /** @param {string | null} id */
  const setFailedPick = (id) => {
    if (failedPick.id === id) return;
    failedPick.id = id;
    for (const listener of [...toolListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  };
  /** @param {boolean} unknown */
  const setToolUnknown = (unknown) => {
    if (toolUnknown.unknown === unknown) return;
    toolUnknown.unknown = unknown;
    for (const listener of [...toolListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  };
  /** @type {any} */
  let pendingDeadline = null;
  const disarmPendingDeadline = () => {
    if (pendingDeadline !== null) { try { target.clearTimeout?.(pendingDeadline); } catch { /* nothing to clear */ } pendingDeadline = null; }
  };
  const armPendingDeadline = () => {
    disarmPendingDeadline();
    pendingDeadline = target.setTimeout?.(() => {
      pendingDeadline = null;
      if (!pendingTool.id) return;
      const lost = pendingTool.id;
      setPendingTool(null);
      setFailedPick(lost);
    }, PENDING_TOOL_DEADLINE_MS) ?? null;
  };
  /**
   * The tool the chip and the starters show: the pick that is waiting for its confirmation, else the confirmed one. A removal
   * is as optimistic as a pick (2026-12-12): the chip goes at once and comes back, with a message, if the shell does not answer.
   */
  const shownToolId = () => (pendingTool.id === '__clear__' ? null : pendingTool.id || tool.id);
  const useHeldSend = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { toolListeners.add(listener); return () => { toolListeners.delete(listener); }; },
    () => heldSend.held, () => heldSend.held,
  );
  const useShownTool = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { toolListeners.add(listener); return () => { toolListeners.delete(listener); }; },
    shownToolId, shownToolId,
  );
  const useFailedPick = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { toolListeners.add(listener); return () => { toolListeners.delete(listener); }; },
    () => failedPick.id, () => failedPick.id,
  );
  const useToolUnknown = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { toolListeners.add(listener); return () => { toolListeners.delete(listener); }; },
    () => toolUnknown.unknown, () => toolUnknown.unknown,
  );

  const currentSession = () => {
    try { return mainViewSession(ctx.sessions?.list?.getSnapshot?.()); } catch { return null; }
  };
  /** The composer's own text, so choosing a tool never costs a typed question. */
  /** @param {string | null} sessionId */
  const draftOf = (sessionId) => {
    try {
      const scope = sessionId && typeof ctx.sessions?.scope === 'function' ? ctx.sessions.scope(sessionId) : null;
      const state = scope && ctx.conversation?.input ? ctx.conversation.input.for(scope).state?.getSnapshot?.() : null;
      return typeof state?.draft === 'string' ? state.draft.slice(0, 100_000) : '';
    } catch { return ''; }
  };
  /**
   * Choosing a tool is the control plane binding this conversation to it. A
   * binding is fixed once the conversation has run something, so the shell may
   * answer by opening a fresh conversation instead — which is why the draft
   * travels with the request.
   * @param {string | null} id
   */
  const bind = (id) => {
    if (!pickNeedsShell({ confirmed: tool.id, pending: pendingTool.id, failed: failedPick.id }, id)) return;
    setFailedPick(null);
    setPendingTool(id ?? '__clear__');
    armPendingDeadline();
    const sessionId = currentSession();
    kit.hub.send('bind-capability', { capabilityId: id, sessionId, draft: draftOf(sessionId) });
  };

  // The shell's answer, and a conversation switch. A tool belongs to a
  // conversation, so moving to another one drops it until the shell says what
  // that one runs.
  ctx.effect(() => kit.hub.on('capability', (/** @type {any} */ data) => {
    disarmPendingDeadline();
    setPendingTool(null);
    setFailedPick(null);
    // UX-8: the shell could not read what this conversation runs; the picker would be a wrong answer, so it says so.
    setToolUnknown(Boolean(data && data.unknown === true));
    setTool(data && typeof data.capabilityId === 'string' ? data.capabilityId : null);
  }), 'evimed-commands: bound capability');
  ctx.effect(() => kit.hub.on('session', () => { disarmPendingDeadline(); setPendingTool(null); setFailedPick(null); setToolUnknown(false); setTool(null); setGeoOptions(null); setVcrOptions(null); }), 'evimed-commands: capability follows the conversation');
  ctx.effect(() => () => { disarmPendingDeadline(); setSendGuard(false); }, 'evimed-commands: release pending composer');

  // 循证 GEO's two options for the project this conversation belongs to —
  // 覆盖周期 and AI 引擎 — and its single-step starters, as the shell reads them
  // from the control plane (`geo`). The frame shows them and reports a change
  // (`geo-options`); the shell writes it to the project. Nothing here decides.
  /** @type {{ value: any }} */
  const geoOptions = { value: null };
  /** @type {Set<() => void>} */
  const geoListeners = new Set();
  /** @param {any} value */
  function setGeoOptions(value) {
    if (geoOptions.value === value) return;
    geoOptions.value = value;
    for (const listener of [...geoListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  }
  const useGeoOptions = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { geoListeners.add(listener); return () => { geoListeners.delete(listener); }; },
    () => geoOptions.value, () => geoOptions.value,
  );
  ctx.effect(() => kit.hub.on('geo', (/** @type {any} */ data) => {
    if (!data || typeof data !== 'object' || data.sessionId !== currentSession()) return;
    setGeoOptions(Array.isArray(data.starters) ? data : null);
  }), 'evimed-commands: GEO options');
  /**
   * A changed option, shown at once and sent to the shell, which writes it to
   * the project and answers with what the project now holds.
   * @param {{ coverageDays?: number, engines?: string[] }} patch
   */
  const changeGeo = (patch) => {
    if (!geoOptions.value) return;
    setGeoOptions({ ...geoOptions.value, ...patch });
    kit.hub.send('geo-options', { sessionId: currentSession(), ...patch });
  };

  // 虚拟临床研究's two options for the study this conversation belongs to — 起点 and
  // 预期用途 — and its single-task starters, as the shell reads them from the
  // control plane (`vcr`). Same contract as GEO's: the frame shows them and
  // reports a change (`vcr-options`); the shell writes it to the study. A
  // control that was refused comes back as the value the study holds.
  /** @type {{ value: any }} */
  const vcrOptions = { value: null };
  /** @type {Set<() => void>} */
  const vcrListeners = new Set();
  /** @param {any} value */
  function setVcrOptions(value) {
    if (vcrOptions.value === value) return;
    vcrOptions.value = value;
    for (const listener of [...vcrListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  }
  const useVcrOptions = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { vcrListeners.add(listener); return () => { vcrListeners.delete(listener); }; },
    () => vcrOptions.value, () => vcrOptions.value,
  );
  ctx.effect(() => kit.hub.on('vcr', (/** @type {any} */ data) => {
    setVcrOptions(data && typeof data === 'object' && Array.isArray(data.starters) ? data : null);
  }), 'evimed-commands: 虚拟临床研究 options');
  /**
   * A changed option, shown at once and sent to the shell, which writes it to
   * the study and answers with what the study now holds.
   * @param {{ start?: string, intendedUse?: string }} patch
   */
  const changeVcr = (patch) => {
    if (!vcrOptions.value) return;
    setVcrOptions({ ...vcrOptions.value, ...patch });
    kit.hub.send('vcr-options', { sessionId: currentSession(), ...patch });
  };

  /**
   * After a pick or a removal the control that was pressed is gone (the picker closes, the chip leaves), so focus goes to
   * where the next step is typed: the composer's editor. After the next frame, once the slot has re-rendered.
   */
  const focusComposer = () => {
    const later = typeof target.requestAnimationFrame === 'function' ? target.requestAnimationFrame.bind(target) : null;
    if (!later) return;
    later(() => {
      try {
        const editor = target.document?.querySelector?.('[data-composer-card] [data-input-scroll] [contenteditable="true"], [data-composer-card] [data-input-scroll] textarea');
        if (editor && typeof editor.focus === 'function') editor.focus();
      } catch { /* focus is a courtesy */ }
    });
  };

  /**
   * Put a question in the composer of the session on screen; with none open,
   * ask the shell for a new conversation carrying it.
   * @param {string} text
   */
  const fill = (text) => {
    const sessionId = currentSession();
    const scope = sessionId && typeof ctx.sessions?.scope === 'function' ? ctx.sessions.scope(sessionId) : null;
    if (scope && ctx.conversation?.input) {
      ctx.conversation.input.for(scope).setDraft(text);
      return;
    }
    target.__EVIMED_SHELL__?.navigate?.('new-task', text);
  };

  // Whether the blank conversation's hero is on screen: it is mounted only while the conversation has nothing in it, so it is the
  // frame's own answer to "has this conversation run something yet" (UX-12).
  const heroSeats = { count: 0 };
  /** @type {Set<() => void>} */
  const heroListeners = new Set();
  const heroSeatCount = () => heroSeats.count;
  /** @param {number} by */
  const moveHeroSeats = (by) => {
    heroSeats.count += by;
    for (const listener of [...heroListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
  };
  const useBlank = () => React.useSyncExternalStore(
    (/** @type {() => void} */ listener) => { heroListeners.add(listener); return () => { heroListeners.delete(listener); }; },
    () => heroSeats.count > 0, () => false,
  );

  // `/工具`: the whole catalogue, searchable, in the kernel's own popup.
  kit.withServices(['commandUi'], (/** @type {any} */ scope) => {
    const options = capabilityOptions(catalogue, geoIds);
    if (!options.length) return;
    scope.effect(() => scope.commandUi.register({
      name: '工具',
      description: () => '选择科研工具',
      available: () => true,
      ui: {
        kind: 'popupSelect',
        // UX-12: on a conversation that already ran something a pick opens a new one, and the row says so.
        options: async () => (heroSeatCount() > 0 ? options : options.map((option) => ({ ...option, detail: `${option.detail} · 新开对话` }))),
        /** @param {{ id: string }} option */
        onSelect(option) { bind(String(option.id)); },
      },
    }), 'evimed-commands: /工具');
  });

  if (React && (catalogue.length || geoIds.length || blankExamples.length)) {
    const starterText = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
    // The chip: a 24 px capsule in the accent's soft fill — the page's one
    // accent (整改方案 §4) — with no outline.
    const chipStyle = {
      display: 'inline-flex', alignItems: 'center', gap: '2px', minWidth: 0, boxSizing: 'border-box',
      height: '24px', padding: '0 4px 0 8px', borderRadius: '999px', fontSize: '12px', lineHeight: '24px',
      background: 'var(--dsw-alias-state-business-tertiary)', color: 'var(--dsw-alias-state-business-primary)',
    };
    // In the toolbar the chip may take what the row has left and no more: the
    // row (`.row`, a size container) holds the `+`, the paperclip, the model
    // and the send button, which the kernel shrinks to icons when the line is
    // short, so about 194 px of the row's width is not the chip's (measured on
    // 0.1.7-rc.2 at 390 px: 70 for `+` and the paperclip, 8 and 12 of gaps, 96
    // for the collapsed model and the send button, and 4 to spare; measured
    // again on 0.2.0-rc.2 with a chip in the row: model 44 + send 34 + the
    // gaps, the row 351 wide and nothing overflowing). Past that
    // the label gives way with an ellipsis instead of wrapping the toolbar.
    const barChipBudget = 'max(56px, calc(100cqw - 194px))';
    // A starter: a 32 px capsule with the one hairline, in the secondary ink.
    const starterStyle = {
      ...textStyle, display: 'inline-flex', alignItems: 'center', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box',
      height: '32px', padding: '0 12px', borderRadius: '999px', cursor: 'pointer', fontFamily: 'inherit',
      border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
    };
    // The defaults the chip leaves unnamed (`FRAME_VOCABULARY`, from the domain).
    const defaults = kit.vocabulary?.chipDefaults ?? {};

    // The chip's menu: a small popover that opens upward, in the kernel's own
    // menu surface. Each setting is a labelled group of choices — a radio group
    // of pills, or (the engines) a list of checkboxes — so nothing is as wide
    // as its longest option.
    const menuStyle = {
      position: 'absolute', bottom: 'calc(100% + 8px)', left: 0, zIndex: 40, boxSizing: 'border-box',
      width: 'max-content', minWidth: '224px', maxWidth: 'min(320px, calc(100vw - 16px))',
      display: 'flex', flexDirection: 'column', gap: '12px', padding: '12px', borderRadius: '12px',
      border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-specific-menu, var(--dsw-alias-bg-layer-3))',
      color: 'var(--dsw-alias-label-primary)', fontSize: '12px', lineHeight: '20px', textAlign: 'left',
      boxShadow: 'var(--dsw-elevation-panel, 0 4px 16px rgba(0,0,0,.12))',
    };
    const groupLabelStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '20px', marginBottom: '4px' };
    const choiceStyle = {
      ...textButton, display: 'inline-flex', alignItems: 'center', height: '24px', lineHeight: '24px', padding: '0 10px',
      borderRadius: '999px', fontSize: '12px', color: 'var(--dsw-alias-label-primary)',
      background: 'var(--dsw-alias-interactive-bg-hover)',
    };
    const chosenStyle = { background: 'var(--dsw-alias-state-business-tertiary)', color: 'var(--dsw-alias-state-business-primary)', fontWeight: 600 };

    /**
     * One setting: its name, and its choices as a radio group. The chosen one
     * is the group's value, so a reader sees the setting, not only its change.
     * @param {{ name: string, choices: { id: string, label: string }[], value: string | null, onPick: (id: string) => void }} props
     */
    const ChoiceGroup = ({ name, choices, value, onPick }) => h('div', { role: 'radiogroup', 'aria-label': name },
      h('div', { style: groupLabelStyle, 'aria-hidden': 'true' }, name),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } }, choices.map((choice) => {
        const chosen = choice.id === value;
        return h('button', {
          key: choice.id, type: 'button', role: 'radio', 'aria-checked': chosen, onClick: () => { if (!chosen) onPick(choice.id); },
          style: chosen ? { ...choiceStyle, ...chosenStyle } : choiceStyle,
        }, choice.label);
      })));

    /** 循证 GEO's two settings: 覆盖周期, and which AI 引擎 to measure (one always stays on). */
    const GeoMenu = () => {
      const options = useGeoOptions();
      if (!options || !options.controls) return null;
      const engines = Array.isArray(options.engines) ? options.engines : [];
      const offered = Array.isArray(options.offered) ? options.offered : [];
      /** @param {string} engine */
      const toggle = (engine) => {
        const next = engines.includes(engine) ? engines.filter((/** @type {string} */ item) => item !== engine) : [...engines, engine];
        const order = offered.map((/** @type {any} */ item) => item.id);
        if (next.length) changeGeo({ engines: order.filter((/** @type {string} */ item) => next.includes(item)) });
      };
      return h(React.Fragment, null,
        h(ChoiceGroup, {
          name: '覆盖周期', value: String(options.coverageDays ?? ''),
          choices: (Array.isArray(options.coverageOptions) ? options.coverageOptions : []).map((/** @type {number} */ days) => ({ id: String(days), label: `${days} 天` })),
          onPick: (/** @type {string} */ id) => changeGeo({ coverageDays: Number(id) }),
        }),
        h('div', { role: 'group', 'aria-label': 'AI 引擎' },
          h('div', { style: groupLabelStyle, 'aria-hidden': 'true' }, 'AI 引擎'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } }, offered.map((/** @type {{ id: string, name: string }} */ engine) => {
            const checked = engines.includes(engine.id);
            return h('label', { key: engine.id, style: { display: 'flex', alignItems: 'center', gap: '8px', minHeight: '24px', cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked, disabled: checked && engines.length === 1, onChange: () => toggle(engine.id) }),
              engine.name);
          }))));
    };

    /**
     * 虚拟临床研究's two settings: 起点, and 预期用途. Each is offered only to a
     * reader who may change it (`startOptions` is empty for one who may not
     * write; 预期用途 is the lead's, `canSetUse`), so the menu never offers a
     * control the server would refuse.
     */
    const VcrMenu = () => {
      const options = useVcrOptions();
      if (!options || !options.controls) return null;
      const startOptions = Array.isArray(options.startOptions) ? options.startOptions : [];
      const useOptions = Array.isArray(options.useOptions) ? options.useOptions : [];
      return h(React.Fragment, null,
        startOptions.length ? h(ChoiceGroup, { name: '起点', choices: startOptions, value: options.start ?? null, onPick: (/** @type {string} */ id) => changeVcr({ start: id }) }) : null,
        options.canSetUse && useOptions.length ? h(ChoiceGroup, { name: '预期用途', choices: useOptions, value: options.intendedUse ?? null, onPick: (/** @type {string} */ id) => changeVcr({ intendedUse: id }) }) : null);
    };

    /**
     * The chip: which tool this conversation runs, the way out of it, and for
     * the two modules the menu of its settings. In a session the hero is gone,
     * so this is the only place that says it. The name alone: what the tool
     * does is in the picker's row; what it needs, how long it takes and its first limit are drawn under the starters.
     *
     * `placement` is where it is drawn: `bar` (the toolbar inside the composer
     * card, width held to what the row has left) or `hero` (the blank
     * conversation's seat). The 「×」 is its own button — one click removes the
     * tool — and the menu is the label's: a second button, so a click on the
     * name never removes anything.
     * @param {{ placement?: 'bar' | 'hero' }} props
     */
    const ToolChip = ({ placement = 'bar' }) => {
      const id = useShownTool();
      const blank = useBlank();
      // The pick on screen that the shell has not confirmed yet: drawn, but visibly not settled (2026-12-12).
      const waiting = usePendingTool() === id && Boolean(id);
      const geoState = useGeoOptions();
      const vcrState = useVcrOptions();
      const model = modelOf(id);
      const [open, setOpen] = React.useState(false);
      const wrap = React.useRef(null);
      const trigger = React.useRef(null);
      const menuRef = React.useRef(null);
      const menuId = React.useId();
      // The menu is anchored to the chip, which sits to the right of `+` and the
      // paperclip; on a narrow screen that would put its right edge past the
      // window's. It is slid back inside the window once it is measured.
      const [slide, setSlide] = React.useState(0);
      const settings = model && model.geo ? geoState : model && model.vcr ? vcrState : null;
      const hasMenu = Boolean(model && settings && settings.controls
        && (model.geo || (Array.isArray(settings.startOptions) && settings.startOptions.length) || (settings.canSetUse && Array.isArray(settings.useOptions) && settings.useOptions.length)));
      const menuOpen = open && hasMenu;
      const suffix = model ? chipSuffix(model, geoState, vcrState, defaults) : '';
      const label = model ? (suffix ? `${model.title} · ${suffix}` : model.title) : '';
      React.useLayoutEffect(() => {
        const menu = menuRef.current;
        if (!menuOpen || !menu || typeof menu.getBoundingClientRect !== 'function') { setSlide(0); return; }
        const width = Number(target.innerWidth) || 0;
        if (!width) return;
        // Measured with no slide applied (the style below is only ever the last one set).
        const rect = menu.getBoundingClientRect();
        const margin = 8;
        let by = 0;
        if (rect.right - slide > width - margin) by = (width - margin) - (rect.right - slide);
        if (rect.left - slide + by < margin) by = margin - (rect.left - slide);
        setSlide(Math.round(by));
      }, [menuOpen, label]);
      React.useEffect(() => {
        if (!menuOpen) return undefined;
        const doc = target.document;
        if (!doc || typeof doc.addEventListener !== 'function') return undefined;
        /** @param {any} event */
        const outside = (event) => { if (wrap.current && !wrap.current.contains(event.target)) setOpen(false); };
        /** @param {any} event */
        const escape = (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          setOpen(false);
          if (trigger.current && typeof trigger.current.focus === 'function') trigger.current.focus();
        };
        doc.addEventListener('pointerdown', outside, true);
        doc.addEventListener('keydown', escape, true);
        return () => { doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', escape, true); };
      }, [menuOpen]);
      if (!model) return null;
      // The name gives way first on a short line: the suffix is what says the
      // conversation is not on the defaults, and it is short.
      const labelNode = h('span', { style: { display: 'inline-flex', minWidth: 0 } },
        h('span', { style: starterText }, model.title),
        suffix ? h('span', { style: { flex: 'none', whiteSpace: 'nowrap' } }, ` · ${suffix}`) : null);
      return h('span', {
        ref: wrap, 'data-evimed-tool-chip': model.id, 'data-evimed-chip-placement': placement,
        ...(waiting ? { 'aria-busy': 'true', 'data-evimed-tool-pending': '', title: `正在选用「${model.title}」` } : {}),
        style: { ...chipStyle, position: 'relative', flex: '0 1 auto', maxWidth: placement === 'bar' ? barChipBudget : '100%', ...(waiting ? { opacity: 0.72 } : {}) },
      },
      hasMenu
        ? h('button', {
          ref: trigger, type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': menuOpen, 'aria-controls': menuOpen ? menuId : undefined,
          'aria-label': `${label}，设置`,
          style: { ...textButton, display: 'inline-flex', alignItems: 'center', gap: '2px', flex: '0 1 auto', minWidth: 0, height: '24px', lineHeight: '24px', padding: 0, color: 'inherit', fontSize: '12px' },
          onClick: () => setOpen(!menuOpen),
        }, labelNode,
        h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
          style: { flex: 'none', transform: menuOpen ? 'rotate(180deg)' : 'none' } }, h('path', { d: 'M3 4.5 6 7.5 9 4.5' })))
        : labelNode,
      h('button', {
        type: 'button', 'aria-label': chipClearLabel(model.title, blank), 'data-evimed-chip-clear': '',
        style: { ...textButton, flex: 'none', height: '20px', lineHeight: '20px', padding: '0 4px', borderRadius: '999px', fontSize: '14px' },
        onClick: () => { bind(null); focusComposer(); },
      }, '×'),
      menuOpen ? h('div', { ref: menuRef, id: menuId, role: 'dialog', 'aria-label': `${model.title}设置`, 'data-evimed-chip-menu': model.id, style: { ...menuStyle, left: `${slide}px` } },
        model.geo ? h(GeoMenu) : h(VcrMenu)) : null);
    };

    // Whether a composer toolbar is on the page to carry the chip: the hero seat
    // draws the chip only when there is none, so a blank conversation that has a
    // session (and so a toolbar) shows it once. A count, because the kernel may
    // keep more than one composer mounted.
    const toolbars = { count: 0 };
    /** @type {Set<() => void>} */
    const toolbarListeners = new Set();
    const useToolbar = () => React.useSyncExternalStore(
      (/** @type {() => void} */ listener) => { toolbarListeners.add(listener); return () => { toolbarListeners.delete(listener); }; },
      () => toolbars.count > 0, () => false,
    );
    /** @param {number} by */
    const toolbarSeats = (by) => {
      toolbars.count += by;
      for (const listener of [...toolbarListeners]) { try { listener(); } catch { /* a listener must not stop the others */ } }
    };

    // The toolbar seats: after the kernel's `+` and our paperclip.
    // Unbound ordinary conversations show the workflow picker here; choosing one
    // swaps this spot cleanly for `ToolChip` inside `BarChip`.
    const WorkflowPicker = () => {
      const selectedTool = useShownTool();
      const unknownTool = useToolUnknown();
      const geoState = useGeoOptions();
      const vcrState = useVcrOptions();
      const pending = usePendingTool();
      const blank = useBlank();
      const [open, setOpen] = React.useState(false);
      const [slide, setSlide] = React.useState(0);
      const slideRef = React.useRef(0);
      const [placement, setPlacement] = React.useState(/** @type {'below' | 'above'} */ ('below'));
      const [portalPos, setPortalPos] = React.useState(
        /** @type {{ top?: number, bottom?: number, left: number, maxHeight: number, placement: 'below' | 'above' } | null} */ (null),
      );
      const wrap = React.useRef(/** @type {any} */ (null));
      const trigger = React.useRef(/** @type {any} */ (null));
      const menuRef = React.useRef(/** @type {any} */ (null));
      const menuId = React.useId();
      const visible = !selectedTool && !unknownTool && !geoState && !vcrState && !target.__EVIMED_FRAME__?.access;
      const menuOpen = visible && open;
      const usePortal = Boolean(createPortal && target.document?.body);
      React.useEffect(() => { if (!visible) setOpen(false); }, [visible]);
      React.useEffect(() => kit.hub.on('session', () => setOpen(false)), []);
      const positionMenu = React.useCallback(() => {
        const menu = menuRef.current;
        if (!menuOpen || !menu) { slideRef.current = 0; setSlide(0); setPortalPos(null); return; }
        const anchorNode = trigger.current || wrap.current;
        const anchor = anchorNode && typeof anchorNode.getBoundingClientRect === 'function' ? anchorNode.getBoundingClientRect() : null;
        const rect = typeof menu.getBoundingClientRect === 'function' ? menu.getBoundingClientRect() : null;
        const viewW = Number(target.innerWidth) || 0;
        const viewH = Number(target.innerHeight) || 0;
        const margin = 12;
        const gap = 8;
        if (usePortal) {
          if (!anchor || (!viewW && !viewH)) {
            setPortalPos({ top: 0, left: margin, maxHeight: 420, placement: 'below' });
            return;
          }
          const spaceBelow = Math.max(0, viewH - anchor.bottom - gap - margin);
          const spaceAbove = Math.max(0, anchor.top - gap - margin);
          const naturalH = Math.ceil(Math.max((Number(menu.scrollHeight) || 0) + 2, Number(rect?.height) || 0)) || 260;
          const menuW = (rect && rect.width > 0 ? rect.width : 0) || Math.min(680, Math.max(220, viewW - margin * 2));
          const left = viewW ? Math.round(Math.max(margin, Math.min(anchor.left, viewW - margin - menuW))) : Math.round(anchor.left);
          if (viewH && spaceBelow >= naturalH) {
            setPortalPos({ top: Math.round(anchor.bottom + gap), left, maxHeight: Math.floor(spaceBelow), placement: 'below' });
          } else if (viewH && spaceAbove >= naturalH) {
            setPortalPos({ bottom: Math.round(viewH - anchor.top + gap), left, maxHeight: Math.floor(spaceAbove), placement: 'above' });
          } else if (viewH) {
            // Neither side alone fits the whole panel (e.g. a very short pane):
            // keep the panel strictly inside `[margin, viewH - margin]` so no edge is clipped.
            const maxHeight = Math.max(120, Math.floor(viewH - margin * 2));
            const height = Math.min(naturalH, maxHeight);
            const preferredTop = spaceBelow >= spaceAbove ? anchor.bottom + gap : anchor.top - gap - height;
            const top = Math.round(Math.max(margin, Math.min(preferredTop, viewH - margin - height)));
            setPortalPos({ top, left, maxHeight, placement: spaceBelow >= spaceAbove ? 'below' : 'above' });
          } else {
            setPortalPos({ top: Math.round(anchor.bottom + gap), left, maxHeight: 420, placement: 'below' });
          }
          return;
        }
        if (!rect) { slideRef.current = 0; setSlide(0); return; }
        if (viewH && anchor) {
          const spaceBelow = viewH - anchor.bottom;
          const spaceAbove = anchor.top;
          setPlacement(spaceBelow < rect.height + 20 && spaceAbove > spaceBelow ? 'above' : 'below');
        }
        if (!viewW) return;
        let by = 0;
        if (rect.right - slideRef.current > viewW - margin) by = (viewW - margin) - (rect.right - slideRef.current);
        if (rect.left - slideRef.current + by < margin) by = margin - (rect.left - slideRef.current);
        slideRef.current = Math.round(by);
        setSlide(slideRef.current);
      }, [menuOpen, usePortal]);
      React.useLayoutEffect(() => { positionMenu(); }, [positionMenu]);
      // The menu is portaled to the end of the page, out of the trigger's tab order, so opening it moves focus to its first
      // row (2026-12-12): a keyboard reader lands where the choices are, and Escape brings focus back to the trigger.
      React.useEffect(() => {
        if (!menuOpen) return;
        const first = menuRef.current?.querySelector?.('[data-evimed-workflow-grid] button:not(:disabled)');
        if (first && typeof first.focus === 'function') first.focus({ preventScroll: true });
      }, [menuOpen]);
      /** @param {any} event */
      const onMenuKey = (event) => {
        const rows = [...(menuRef.current?.querySelectorAll?.('[data-evimed-workflow-grid] button:not(:disabled)') ?? [])];
        const next = pickerFocusIndex(event, rows.indexOf(target.document?.activeElement), rows.length);
        if (next === null) return;
        event.preventDefault();
        rows[next]?.focus?.();
      };
      React.useEffect(() => {
        if (!menuOpen || !usePortal) return undefined;
        const onUpdate = () => positionMenu();
        target.addEventListener?.('resize', onUpdate);
        target.document?.addEventListener?.('scroll', onUpdate, true);
        return () => {
          target.removeEventListener?.('resize', onUpdate);
          target.document?.removeEventListener?.('scroll', onUpdate, true);
        };
      }, [menuOpen, usePortal, positionMenu]);
      React.useEffect(() => {
        if (!menuOpen) return undefined;
        const doc = target.document;
        if (!doc || typeof doc.addEventListener !== 'function') return undefined;
        /** @param {any} event */
        const outside = (event) => {
          if (wrap.current?.contains?.(event.target)) return;
          if (menuRef.current?.contains?.(event.target)) return;
          setOpen(false);
        };
        /** @param {any} event */
        const escape = (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          setOpen(false);
          if (trigger.current && typeof trigger.current.focus === 'function') trigger.current.focus();
        };
        doc.addEventListener('pointerdown', outside, true);
        doc.addEventListener('keydown', escape, true);
        return () => { doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', escape, true); };
      }, [menuOpen]);
      // UX-8: the shell could not read which tool this conversation runs. Drawing the picker would offer to bind a conversation
      // that may already be bound, so the chip's place says so and a click asks again.
      if (!selectedTool && unknownTool && !geoState && !vcrState && !target.__EVIMED_FRAME__?.access) {
        return h('button', { type: 'button', 'data-evimed-tool-unknown': '', style: { ...textButton, fontSize: '12px' },
          onClick: () => kit.hub.send('capability-reread', { sessionId: currentSession() }) }, '科研工具未读到 · 重试');
      }
      if (!visible) return null;
      const workflows = capabilityOptions(catalogue, geoIds);
      const entryById = new Map(catalogue.map((/** @type {any} */ entry) => [String(entry.id), entry]));
      // Pair the two 2-item categories on row 1 and the two 4-item categories on row 2
      // so the desktop 2×2 quadrant popover stays compact (~230 px tall) with zero wasted space.
      const groupOrder = ['临床证据', '写作与传播', '药学评价', '研究设计与数据'];
      const toneByCategory = /** @type {Record<string, string>} */ ({
        '临床证据': 'clinical', '药学评价': 'pharma', '研究设计与数据': 'design', '写作与传播': 'writing',
      });
      /** @type {Map<string, { option: { id: string, label: string, detail: string }, summary: string, availability: { label: string, text?: string } | null }[]>} */
      const grouped = new Map();
      for (const option of workflows) {
        const entry = entryById.get(option.id);
        const category = typeof entry?.category === 'string' ? entry.category.trim() : '';
        const summary = toolRowDescription(entry);
        const list = grouped.get(category) ?? [];
        list.push({ option, summary, availability: entry?.availability && typeof entry.availability.label === 'string' ? entry.availability : null });
        grouped.set(category, list);
      }
      const categories = [...grouped.keys()].sort((a, b) => {
        const ia = groupOrder.indexOf(a);
        const ib = groupOrder.indexOf(b);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return 0;
      });
      const menuPlacement = usePortal ? (portalPos?.placement ?? 'below') : placement;
      const workflowMenuStyle = usePortal
        ? (portalPos
          ? {
            position: 'fixed', left: `${portalPos.left}px`, maxHeight: `${portalPos.maxHeight}px`,
            ...(portalPos.top !== undefined ? { top: `${portalPos.top}px`, bottom: 'auto' } : { bottom: `${portalPos.bottom}px`, top: 'auto' }),
          }
          : { position: 'fixed', left: '-9999px', top: '-9999px', visibility: 'hidden' })
        : { left: `${slide}px` };
      const menuNode = menuOpen ? h('div', {
        ref: menuRef, id: menuId, role: 'dialog', 'aria-label': '选择科研工具', onKeyDown: onMenuKey,
        'data-evimed-home-workflows': '', 'data-placement': menuPlacement,
        ...(usePortal ? { 'data-portal': '' } : {}),
        style: workflowMenuStyle,
      },
      workflows.length ? h(React.Fragment, null,
        h('div', { 'data-evimed-workflow-groups': '' }, categories.map((category) => {
          const items = grouped.get(category) ?? [];
          const tone = toneByCategory[category] ?? 'default';
          return h('section', { key: category || '__default__', 'data-evimed-workflow-group': tone },
            category ? h('div', { 'data-evimed-workflow-group-label': '' },
              h('span', { 'data-evimed-workflow-dot': tone, 'aria-hidden': true }),
              h('span', null, category)) : null,
            h('div', { 'data-evimed-workflow-grid': '' }, items.map(({ option, summary, availability }) => h('button', {
              key: option.id, type: 'button', disabled: Boolean(pending), title: option.detail,
              // UX-20: the purpose, duration and materials are the button's description for a screen reader, not hidden from it.
              ...(summary || availability ? { 'aria-describedby': `${menuId}-d-${option.id}` } : {}),
              onClick: () => { setOpen(false); bind(option.id); focusComposer(); },
            },
            h('span', { 'data-evimed-workflow-title': '' }, option.label,
              // UX-3: a label on the tool when its engine cannot run now — never a gate: the row stays clickable.
              availability ? h('span', { 'data-evimed-workflow-tag': '', style: { marginLeft: '6px', fontSize: '11px', opacity: 0.7 } }, availability.label) : null),
            summary || availability ? h('span', { 'data-evimed-workflow-desc': '', id: `${menuId}-d-${option.id}` }, [availability?.text, summary].filter(Boolean).join(' · ')) : null))));
        })),
        h('div', { 'data-evimed-workflow-footer': '' }, pickerFootnotes({ blank, catalogue: kit.frame.catalogue, availabilityKnown: kit.frame.availabilityKnown })
          .map((line, index) => h('p', { key: index, style: { margin: index ? '2px 0 0' : 0 } }, line))))
        : h('p', { role: 'status', style: { ...textStyle, padding: '12px 10px', margin: 0 } },
          // UX-9: a list that could not be read is not a platform with no tools.
          kit.frame.catalogue === 'unavailable' ? '科研工具列表暂时读不到。可以直接输入问题，稍后再试。' : '暂无可选择的科研工具，可以直接输入问题')) : null;
      return h('span', { ref: wrap, 'data-evimed-workflow-picker': '' },
        h('button', {
          ref: trigger, type: 'button', disabled: Boolean(pending),
          'data-evimed-workflow-trigger': '', 'data-open': menuOpen ? '' : undefined, 'aria-label': '选择科研工具',
          'aria-haspopup': 'dialog', 'aria-expanded': menuOpen, 'aria-controls': menuOpen ? menuId : undefined,
          onMouseDown: (/** @type {any} */ event) => event.preventDefault(),
          onClick: () => setOpen((/** @type {boolean} */ shown) => !shown),
          onKeyDown: (/** @type {any} */ event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); } },
        },
        h('svg', { 'aria-hidden': true, width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.5, strokeLinejoin: 'round', strokeLinecap: 'round' },
        h('path', { d: 'M8 2.2 13.5 5.4 8 8.6 2.5 5.4 8 2.2Z M2.5 8.4 8 11.6 13.5 8.4 M2.5 11.4 8 14.6 13.5 11.4' })),
        h('span', null, '科研工具'),
        h('svg', { 'aria-hidden': true, width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', style: { transform: menuOpen ? 'rotate(180deg)' : undefined } },
        h('path', { d: 'm4 6 4 4 4-4' }))),
        menuNode ? (usePortal ? createPortal(menuNode, target.document.body) : menuNode) : null);
    };
    kit.guarded('workflow picker', () => kit.occupy({ slot: 'conversation.input.left', id: 'evimed-workflows', order: 5 }, WorkflowPicker));

    // The toolbar seat: after the kernel's `+` and the paperclip.
    const BarChip = () => {
      React.useLayoutEffect(() => { toolbarSeats(1); return () => { toolbarSeats(-1); }; }, []);
      return h(SourceScopeChip);
    };
    kit.guarded('tool chip', () => kit.occupy({ slot: 'conversation.input.left', id: 'evimed-tool', order: 10 }, BarChip));
    // UX-6: while a pick waits for the shell nothing is said (the chip is already there); a pick that did not come back in time
    // is said once, with a way to try it again and the way out of a stuck binding.
    const PendingToolNotice = () => {
      const failed = useFailedPick();
      const held = useHeldSend();
      const pending = usePendingTool();
      // A send pressed while the pick waits: said once, so the Send key is never silently dead.
      if (!failed && held && pending) {
        const waiting = pending === '__clear__' ? null : modelOf(pending);
        return h('div', { role: 'status', 'data-evimed-pending-tool': '', 'data-evimed-send-held': '', style: { ...textStyle, margin: '0 auto 8px' } },
          waiting ? `正在选用「${waiting.title}」，确认后即可发送` : '正在取消科研工具，确认后即可发送');
      }
      if (!failed) return null;
      const lost = failed === '__clear__' ? null : modelOf(failed);
      return h('div', { role: 'status', 'data-evimed-pending-tool': '', style: { ...textStyle, margin: '0 auto 8px' } },
        failed === '__clear__' ? '没有取消科研工具，已保留原来的选择，请重试' : `没有选上「${lost?.title ?? '这个科研工具'}」，已保留原来的选择，请重试`,
        h('button', { type: 'button', 'data-evimed-pending-retry': '', style: { ...textButton, marginLeft: 8 }, onClick: () => bind(failed === '__clear__' ? null : failed) }, '重试'),
        h('button', { type: 'button', style: { ...textButton, marginLeft: 8 }, onClick: () => {
          const draft = draftOf(currentSession());
          target.__EVIMED_SHELL__?.navigate?.('new-task', draft || undefined);
        } }, '取消并新建对话'));
    };
    kit.guarded('pending tool notice', () => kit.occupy({ slot: 'conversation.input.dock', id: 'evimed-pending-tool', order: 5 }, PendingToolNotice));

    const SourceScopeChip = () => {
      const selectedTool = useShownTool();
      const geoState = useGeoOptions();
      const [selection, setSelection] = React.useState(null);
      const [failed, setFailed] = React.useState(false);
      React.useEffect(() => {
        const read = () => {
          setSelection(null);
          const sessionId = currentSession();
          if (sessionId) void kit.hub.request('source-scope', { sessionId }).catch(() => {});
        };
        const result = kit.hub.on('source-scope-result', (/** @type {any} */ data) => {
          if (data.ok && data.sessionId === currentSession()) { setSelection(data); setFailed(false); }
        });
        const switched = kit.hub.on('session', read);
        read();
        return () => { result(); switched(); };
      }, []);
      if (!selectedTool && !geoState?.unavailable && !selection?.sourceIds?.length && !selection?.originReference) return null;
      // One budget for all EviMed controls, so the kernel can still measure
      // when its model picker must collapse, with no wrapped or scrolling row.
      return h('span', { 'data-evimed-composer-context': true,
        style: { display: 'inline-flex', alignItems: 'center', gap: '4px', minWidth: 0, maxWidth: barChipBudget, flex: '0 1 auto' } },
        h(ToolChip, { placement: 'bar' }),
        geoState?.unavailable ? h('span',{role:'status',style:{fontSize:'12px',overflowWrap:'anywhere'}},geoState.unavailable) : null,
        selection?.originReference ? h('button', { type: 'button', 'data-evimed-origin-reference': true,
          style: { ...chipStyle, ...textButton, flex: '0 1 auto', minWidth: 0, fontSize: '12px', maxWidth: barChipBudget },
          'aria-label': `来自：${selection.originReference.title}`,
          onClick: () => (selection.originReference.kind === 'frontier-item'
            ? kit.hub.send('open-item', { itemId: selection.originReference.id })
            : kit.hub.send('open-event', { eventId: selection.originReference.id })) }, h('span', { style: starterText }, '来自：', selection.originReference.title)) : null,
        selection?.sourceIds?.length ? h('span' , { style: { ...chipStyle, flex: 'none', whiteSpace: 'nowrap' }, 'data-evimed-source-scope': selection.sourceIds.length },
        h('span', null, `${selection.sourceIds.length} 份资料`),
        h('button', { type: 'button', style: textButton, 'aria-label': failed ? '移除资料范围失败，重试' : '移除资料范围',
          onClick: async () => {
            try {
              const result = await kit.hub.request('source-scope', { sessionId: selection.sessionId, sourceIds: [], sourceScopeMode: 'project' });
              if (!result.ok) setFailed(true);
            } catch { setFailed(true); }
          },
        }, failed ? '重试' : '×')) : null);
    };

    /**
     * The tool's example questions, as pills the reader can start from. Drawn
     * on the hero only (below): the hero is the blank conversation by the
     * kernel's own definition, and once something has been asked three more
     * pills under every reply would be noise — measured on
     * evimed-6af04c41d3f5-1, where a guess at "blank" from the run state left
     * them under the first answer.
     */
    const Starters = () => {
      const id = useShownTool();
      const geoState = useGeoOptions();
      const vcrState = useVcrOptions();
      const model = modelOf(id);
      if (!model && !geoState) return null;
      // A module's single steps (循证 GEO's, 虚拟临床研究's single tasks): a short
      // name on the pill, a whole sentence into the composer — never sent.
      if (!model || model.geo || model.vcr) {
        const options = model?.vcr ? vcrState : geoState;
        const starters = options && Array.isArray(options.starters) ? options.starters : [];
        if (!starters.length && !options?.unavailable) return null;
        return h('div', {
          'data-evimed-tool-starters': model?.id ?? 'geo',
          style: { flexBasis: '100%', display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '8px', minWidth: 0 },
        }, options?.unavailable ? h('p',{role:'status',style:{fontSize:'14px',margin:0}},options.unavailable) : null,
        starters.map((/** @type {{ label: string, draft: string }} */ starter) => h('button', { key: starter.label, type: 'button', title: starter.draft, style: starterStyle, onClick: () => fill(starter.draft) }, h('span', { style: starterText }, starter.label))));
      }
      const facts = toolFactLines(model);
      if (!model.starters.length && !facts.length) return null;
      return h('span', { 'data-evimed-tool-starters': model.id, style: { display: 'contents' } },
        model.starters.slice(0, 3).map((/** @type {string} */ starter) => h('button', {
          key: starter, type: 'button', title: starter, style: starterStyle, onClick: () => fill(starter),
        }, h('span', { style: starterText }, starter))),
        // W4-14 / UX-2 / UX-3: under the pills, one line for each fact the person needs before starting. A label, never a gate.
        facts.length ? h('div', { 'data-evimed-tool-facts': model.id, style: { flexBasis: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px', minWidth: 0 } },
          facts.map((/** @type {string} */ line) => h('p', { key: line, style: { ...textStyle, fontSize: '12px', margin: 0, textAlign: 'center', overflowWrap: 'anywhere' } }, line))) : null);
    };

    /**
     * What a blank conversation with no tool chosen offers: a few things to
     * start from, as three action rows on ordinary homes or the existing scoped/module project pills. A short name
     * on each, the whole sentence into the composer — never sent — so the
     * reader changes it before it goes. They are not a description of the
     * system: they say what can be asked, and they go the moment something is.
     */
    const BlankExamples = () => {
      const geoState = useGeoOptions();
      const vcrState = useVcrOptions();
      const home = !target.__EVIMED_FRAME__?.access && !geoState && !vcrState;
      if (!home) return h('div', {
        'data-evimed-blank-examples': '',
        style: { width: '100%', maxWidth: 'var(--dsh-composer-card-max-width, 952px)', margin: '8px auto 0', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '8px', minWidth: 0 },
      }, blankExamples.map((example) => h('button', {
        key: example.label, type: 'button', title: example.draft, style: starterStyle, onClick: () => fill(example.draft),
      }, h('span', { style: starterText }, example.label))));
      const icons = [
        { stroke: 'var(--dsw-specific-brand-ink)', d: 'M5 2h6l3 3v10H5z M10 2v4h4 M7 9h5 M7 12h4' },
        { stroke: 'var(--dsw-alias-state-success-primary)', d: 'M2 3h12v11H2z M2 7h12 M6 7v7 M2 10h12' },
        { stroke: 'var(--dsw-alias-state-warn-label)', d: 'M2 3h12v8H2z M8 11v4 M5 15l3-2 3 2' },
      ];
      return h('div', { 'data-evimed-blank-examples': '', 'data-evimed-general-home': '' },
        blankExamples.slice(0, 3).map((example, index) => h('button', {
          key: example.label, type: 'button', title: example.draft, onClick: () => fill(example.draft),
        }, h('svg', { 'aria-hidden': true, width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: icons[index].stroke,
          strokeWidth: 1.5, strokeLinejoin: 'round', strokeLinecap: 'round' }, h('path', { d: icons[index].d })), h('span', null, example.label))));
    };

    /**
     * The starters on the blank conversation, and the chip when the composer
     * has no toolbar to carry it. The toolbar seats render only inside a
     * session (`input !== undefined && sessionId !== undefined`); with one —
     * which is what a conversation the shell created has, blank or not — the
     * chip is in the toolbar and this seat holds the starters alone. Without
     * one, a tool chosen in the picker lands here, the chip with its menu (which
     * opens upward over the headline) and the starters beside it, held to the
     * composer's width and centred, so nothing there can stretch the composer
     * again. The hero seat renders only while the conversation is blank.
     */
    const HeroTools = () => {
      const id = useShownTool();
      const geoState = useGeoOptions();
      const vcrState = useVcrOptions();
      const hasToolbar = useToolbar();
      const model = modelOf(id);
      React.useLayoutEffect(() => { moveHeroSeats(1); return () => { moveHeroSeats(-1); }; }, []);
      const isModule = Boolean((model && (model.geo || model.vcr)) || geoState || vcrState);
      const isGeneralHome = !target.__EVIMED_FRAME__?.access && !isModule
        && (Boolean(model) || blankExamples.length > 0);
      React.useEffect(() => {
        if (!isGeneralHome) return undefined;
        kit.hub.send('home-visibility', { visible: true });
        return () => kit.hub.send('home-visibility', { visible: false });
      }, [isGeneralHome]);
      if (!model && !geoState?.starters?.length && !geoState?.unavailable) return blankExamples.length ? h(BlankExamples) : null;
      return h('div', {
        'data-evimed-hero-tools': model?.id ?? 'geo',
        // Selecting an ordinary research workflow keeps the same unified home
        // surface; only module workbenches (GEO / VCR) switch to module hero.
        ...(isGeneralHome ? { 'data-evimed-general-home': '' } : {}),
        // A module's page says where the work stands and what it lacks, beside this frame: its blank conversation has no greeting of its own (`runtimeUiShell`).
        ...(!model || model.geo || model.vcr ? { 'data-evimed-module-hero': '' } : {}),
        style: { width: '100%', maxWidth: 'var(--dsh-composer-card-max-width, 952px)', margin: '8px auto 0', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '8px', minWidth: 0 },
      }, hasToolbar || !model ? null : h(ToolChip, { placement: 'hero' }), h(Starters));
    };
    kit.guarded('hero tools', () => kit.occupy({ slot: 'conversation.hero.agentPreset', priority: -1 }, HeroTools));
  }

  // `@` knowledge-base references.
  // Native serialization calls every reference with the same attempt signal. Collect those references before
  // saving the scope once, then let the native send proceed. Removed chips never join this attempt.
  const selections = new WeakMap();
  kit.withServices(['inputTriggers'], (/** @type {any} */ scope) => {
    scope.effect(() => scope.inputTriggers.registerSource({
      trigger: '@',
      name: '知识库',
      order: 20,
      /** @param {any} _session @param {{ query: string, signal: AbortSignal }} request */
      async candidates(_session, { query, signal }) {
        let result = null;
        try { result = await kit.hub.request('kb-query', { query: String(query ?? '').slice(0, 200) }, 5000); } catch { return []; }
        return signal?.aborted ? [] : knowledgeCandidates(result);
      },
      /** @param {{ candidate: { value?: string } }} pick */
      onPick({ candidate }) {
        const reference = knowledgeReference(candidate.value);
        if (!reference) return undefined;
        return { insert: kit.knowledgeChip(reference) };
      },
      codec: {
        /** @param {string} ref */
        clipboardText: (ref) => `@${knowledgeReference(ref)?.title ?? ''}`,
        /** @param {string} ref @param {AbortSignal} signal */
        serialize: async (ref, signal) => {
          const reference = knowledgeReference(ref);
          if (!reference || signal?.aborted) throw new Error('资料引用无法使用，请重新选择');
          const sessionId = mainViewSession(ctx.sessions.list.getSnapshot());
          if (!sessionId) throw new Error('对话暂时无法打开');
          let selection = selections.get(signal);
          if (!selection) {
            selection = { ids: new Set(), promise: null };
            const current = selection;
            current.promise = Promise.resolve().then(async () => {
              if (signal.aborted) throw new Error('发送已取消');
              const result = await kit.hub.request('source-scope', { sessionId, sourceIds: [...current.ids] });
              if (!result?.ok) throw new Error('无法保存资料范围，请重试');
            });
            selections.set(signal, selection);
          }
          selection.ids.add(reference.id);
          await selection.promise;
          return knowledgeSerialization(ref, knowledgeDir);
        },
      },
    }), 'evimed-commands: @ knowledge base');
  });
}

/** The body as the socket's build composes it. */
export const BODY = Object.freeze({
  name: 'commands',
  inject,
  parts: Object.freeze([frameStyles, mainViewSession, capabilityOptions, toolPageModel, toolDurationText, toolFactLines, toolRowDescription, chipClearLabel, pickNeedsShell, pickerFootnotes, pickerFocusIndex, chipSuffix, knowledgeCandidates, knowledgeReference, knowledgeSerialization, apply]),
});
