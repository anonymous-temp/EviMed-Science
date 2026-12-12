/**
 * A same-frame adapter for plain numbered citations in a native Markdown answer.
 * The pinned Markdown renderer exposes no inline extension point. Its text nodes
 * stay untouched: bounded link faces are positioned over their exact ranges and
 * navigate only to a unique source in the same answer's numbered bibliography.
 * Remove this adapter when the native renderer exposes inline citation controls.
 */

/** @param {any} step */
export function citationMarkersInStep(step) {
  if (!step?.matches?.('[data-chat-flow-kind="assistant-step"]')) return [];
  const section = /^(?:参考文献|参考资料|参考来源|文献来源|references|bibliography|sources)(?:\s*[（(][^()（）]{1,40}[)）])?\s*[：:]?$/iu;
  /** @type {Map<number, string | null>} */
  const sources = new Map();
  /** @type {Set<any>} */
  const lists = new Set();
  for (const list of step.querySelectorAll('ol')) {
    if (list.hasAttribute('reversed') || list.closest('[data-chat-flow-kind]') !== step || list.closest('blockquote,pre,code,[data-evimed-sources],[data-slot="conversation.chat.reasoning.body"]')) continue;
    const heading = list.previousElementSibling;
    if (!heading) continue;
    const text = heading.textContent?.trim() ?? '';
    const tail = heading.tagName === 'P' && heading.lastElementChild?.tagName === 'STRONG'
      ? heading.lastElementChild.textContent?.trim() ?? '' : '';
    if (!section.test(text) && !section.test(tail)) continue;
    if (!/^H[1-6]$/.test(heading.tagName) && heading.tagName !== 'P') continue;
    lists.add(list);
    let index = Number(list.getAttribute('start') || 1);
    for (const entry of list.children) {
      if (entry.tagName !== 'LI') continue;
      if (entry.hasAttribute('value')) index = Number(entry.getAttribute('value'));
      const number = index++;
      if (!Number.isInteger(number) || number < 1 || number > 999) continue;
      // An authored label inside a list item can disagree with the visible
      // list counter. Never turn that ambiguity into a confident source link.
      const explicit = /^\s*\[([1-9]\d{0,2})\]/.exec(entry.textContent ?? '');
      if (explicit && Number(explicit[1]) !== number) { sources.set(number, null); continue; }
      const links = Array.from(entry.querySelectorAll('a[href]')).filter((/** @type {any} */ anchor) =>
        !anchor.hasAttribute('download') && !anchor.closest('pre,code,blockquote,ol ol,ul'));
      let href = null;
      if (links.length === 1) {
        try {
          const url = new URL(/** @type {any} */ (links[0]).href);
          if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) href = url.href;
        } catch { /* A malformed or partial streaming address has no destination. */ }
      }
      if (sources.has(number)) sources.set(number, null); else sources.set(number, href);
    }
  }
  if (!sources.size) return [];
  const doc = step.ownerDocument;
  const walker = doc.createTreeWalker(step, 4);
  /** @type {{ node: any, start: number, end: number, number: number, href: string }[]} */
  const found = [];
  let node;
  while ((node = walker.nextNode())) {
    const element = node.parentElement;
    if (!element || element.closest('[data-chat-flow-kind]') !== step
      || element.closest('a,button,pre,code,blockquote,h1,h2,h3,h4,h5,h6,[role="button"],[role="dialog"],[role="menu"],[role="tooltip"],[data-slot="conversation.chat.reasoning.body"]')
      || [...lists].some(list => list.contains(element))) continue;
    let owned = false;
    for (let parent = element; parent && parent !== step; parent = parent.parentElement) {
      if (Array.from(parent.attributes ?? []).some((/** @type {any} */ attribute) => /^data-evimed-/.test(attribute.name))) { owned = true; break; }
    }
    if (owned) continue;
    const text = node.nodeValue ?? '';
    const re = /\[([1-9]\d{0,2})\]/g;
    let match;
    while ((match = re.exec(text))) {
      const start = match.index, end = start + match[0].length;
      if (text[start - 1] === '[' || text[end] === ']') continue;
      const number = Number(match[1]), href = sources.get(number);
      if (href) found.push({ node, start, end, number, href });
    }
  }
  return found;
}

/** Match the text surface, including translucent ancestor backgrounds, without changing native nodes.
 * Background images cannot be sampled here; the surface color remains the fallback for those.
 * @param {any} target @param {any} element @param {string} fallback
 */
export function citationMarkerBackdrop(target, element, fallback) {
  const parse = (/** @type {string} */ value) => {
    const match = /^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/.exec(value);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])] : null;
  };
  const base = parse(fallback) ?? [243, 246, 252, 1];
  const layers = [];
  for (let current = element; current; current = current.parentElement) {
    const color = parse(target.getComputedStyle(current).backgroundColor);
    if (!color || color[3] <= 0) continue;
    layers.push(color);
    if (color[3] >= 1) break;
  }
  for (const layer of layers.reverse()) {
    for (let index = 0; index < 3; index += 1) base[index] = layer[index] * layer[3] + base[index] * (1 - layer[3]);
  }
  return `rgb(${base.slice(0, 3).map(value => Math.round(value)).join(', ')})`;
}

/** @param {any} target */
export function installCitationMarkers(target) {
  const doc = target?.document;
  if (!doc?.body || !doc.documentElement || typeof target.MutationObserver !== 'function') return () => {};
  const root = doc.createElement('div');
  root.setAttribute('data-evimed-citation-markers', '');
  doc.body.appendChild(root);
  /** @type {Map<any, any>} */
  const layers = new Map();
  let disposed = false, dirty = true, queued = false, animation = 0;
  const schedule = (/** @type {boolean} */ rescan = false) => {
    if (disposed) return;
    dirty ||= rescan;
    if (queued) return;
    queued = true;
    animation = target.requestAnimationFrame(flush);
  };
  function flush() {
    queued = false;
    if (disposed) return;
    if (dirty) {
      dirty = false;
      const seen = new Set();
      for (const step of doc.querySelectorAll('[data-chat-flow-kind="assistant-step"]')) {
        for (const marker of citationMarkersInStep(step)) {
          const key = `${marker.start}:${marker.end}:${marker.number}:${marker.href}`;
          let byNode = layers.get(marker.node);
          if (!byNode) { byNode = new Map(); layers.set(marker.node, byNode); }
          let item = byNode.get(key);
          if (!item) {
            const anchor = doc.createElement('a');
            anchor.className = 'evimed-citation-marker';
            anchor.href = marker.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
            const face = doc.createElement('span');
            face.textContent = String(marker.number);
            face.setAttribute('aria-hidden', 'true');
            anchor.appendChild(face);
            anchor.setAttribute('aria-label', `查看参考文献 ${marker.number}`);
            root.appendChild(anchor);
            item = { ...marker, anchor, key }; byNode.set(key, item);
          }
          seen.add(item);
        }
      }
      for (const [node, items] of layers) {
        for (const [key, item] of items) if (!seen.has(item)) { item.anchor.remove(); items.delete(key); }
        if (!items.size) layers.delete(node);
      }
    }
    // Hide our own faces while checking whether another part of the interface
    // covers the source text; never make a hidden/obscured marker clickable.
    root.style.display = 'none';
    const backdrops = new Map();
    for (const items of layers.values()) for (const item of items.values()) {
      const range = doc.createRange();
      try { range.setStart(item.node, item.start); range.setEnd(item.node, item.end); } catch { item.anchor.hidden = true; continue; }
      const boxes = range.getClientRects();
      if (boxes.length !== 1) { item.anchor.hidden = true; continue; }
      const box = boxes[0];
      if (!box.width || !box.height || box.left < 0 || box.top < 0 || box.right > target.innerWidth || box.bottom > target.innerHeight) { item.anchor.hidden = true; continue; }
      const under = doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!under || !(under === item.node.parentElement || item.node.parentElement.contains(under))) { item.anchor.hidden = true; continue; }
      item.anchor.hidden = false;
      if (!backdrops.has(item.node.parentElement)) {
        item.anchor.style.removeProperty('background-color');
        backdrops.set(item.node.parentElement, citationMarkerBackdrop(target, item.node.parentElement, target.getComputedStyle(item.anchor).backgroundColor));
      }
      Object.assign(item.anchor.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
      item.anchor.style.backgroundColor = backdrops.get(item.node.parentElement);
      // The face is a true circle inside the original text's hit area. Keep
      // neighboring citations separate and fit up to three digits within it.
      const diameter = Math.max(0, Math.min(20, box.width - 2, box.height));
      const face = item.anchor.firstElementChild;
      const digits = String(item.number).length;
      Object.assign(face.style, { width: `${diameter}px`, height: `${diameter}px`, fontSize: `${Math.min(12, Math.max(1, (diameter - 3) / (0.62 * digits)))}px` });
    }
    root.style.display = '';
  }
  const observer = new target.MutationObserver((/** @type {any[]} */ records) => {
    if (records.some(record => !root.contains(record.target) && ![...record.addedNodes, ...record.removedNodes].some(node => node === root))) schedule(true);
  });
  observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'start', 'value', 'data-chat-flow-kind'] });
  const reflow = () => schedule(false);
  target.addEventListener('scroll', reflow, true);
  target.addEventListener('resize', reflow);
  doc.fonts?.ready?.then(() => schedule());
  schedule(true);
  return () => {
    disposed = true; observer.disconnect(); target.cancelAnimationFrame(animation);
    target.removeEventListener('scroll', reflow, true); target.removeEventListener('resize', reflow);
    root.remove(); layers.clear();
  };
}

/** @param {any} target */
export function installCitationMarkerBootstrap(target = globalThis) {
  const key = '__EVIMED_CITATION_MARKERS__';
  target[key]?.();
  if (target.__EVIMED_FRAME__?.version !== 1 || target.__EVIMED_FRAME__?.off?.includes('shell') || !target.document?.head) return;
  const style = target.document.createElement('style');
  style.textContent = '[data-evimed-citation-markers] a.evimed-citation-marker:not([hidden]){position:fixed;z-index:20;display:inline-flex;align-items:center;justify-content:center;background:#f3f6fc;background:light-dark(#f3f6fc,var(--evimed-home-canvas,var(--dsw-alias-bg-base,#0f1318)));text-decoration:none;cursor:pointer}[data-evimed-citation-markers] a.evimed-citation-marker>span{display:inline-flex;box-sizing:border-box;align-items:center;justify-content:center;flex:none;border-radius:50%;background:var(--dsw-alias-state-business-tertiary,light-dark(#e7f0fc,#1c3453));color:var(--dsw-specific-brand-ink,light-dark(#0a5dc1,#7dd3fc));font:500 12px/1 sans-serif;font-variant-numeric:tabular-nums;transition:background-color var(--dur-fast,120ms) ease,color var(--dur-fast,120ms) ease}[data-evimed-citation-markers] a.evimed-citation-marker:hover>span,[data-evimed-citation-markers] a.evimed-citation-marker:focus-visible>span{background:var(--dsw-alias-state-business-primary,light-dark(#0a5dc1,#7dd3fc));color:light-dark(#fff,#06132b)}[data-evimed-citation-markers] a.evimed-citation-marker:focus-visible{outline:2px solid var(--dsw-specific-brand-ink,#0a5dc1);outline-offset:2px}@media (prefers-reduced-motion:reduce){[data-evimed-citation-markers] a.evimed-citation-marker>span{transition:none}}@media (forced-colors:active){[data-evimed-citation-markers] a.evimed-citation-marker{background:Canvas}[data-evimed-citation-markers] a.evimed-citation-marker>span{color:LinkText;background:Canvas;outline:1px solid LinkText}}';
  style.setAttribute('data-evimed-citation-marker-style', '');
  target.document.head.appendChild(style);
  let release = () => {};
  let disposed = false;
  const start = () => { if (!disposed) release = installCitationMarkers(target); };
  if (target.document.body) start();
  else target.document.addEventListener('DOMContentLoaded', start, { once: true });
  target[key] = () => { disposed = true; target.document.removeEventListener('DOMContentLoaded', start); release(); style.remove(); delete target[key]; };
}

/** Bootstrap is delivered with the frame document, with no image-baked client change. */
export function citationMarkerBootstrapSource() {
  return `(() => {\n${[citationMarkersInStep, citationMarkerBackdrop, installCitationMarkers, installCitationMarkerBootstrap].map(part => part.toString()).join('\n')}\ntry { installCitationMarkerBootstrap(globalThis); } catch { /* Optional presentation must not prevent the conversation from booting. */ }\n})();`;
}
