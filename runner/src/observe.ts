// What Claude sees of a page each turn: the address, the title and a numbered list of the
// elements it can use. Runs inside the page (as a string, so the Worker needs no DOM types).
// Each element gets data-beraced-idx for this turn, plus a stable CSS selector that is kept
// in the recipe. Field values are never read, so a typed password can't leak into the list.

export interface Observation {
  url: string;
  title: string;
  elements: { i: number; tag: string; role?: string; type?: string; text: string; selector: string }[];
}

export const OBSERVE_JS = String.raw`(() => {
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=checkbox],[role=menuitem],[role=tab],[role=switch],[role=radio],summary,[contenteditable=true]';
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') return false;
    return r.bottom > -100 && r.top < innerHeight * 2.5;
  };
  const unique = (s) => { try { return document.querySelectorAll(s).length === 1; } catch (e) { return false; } };
  const q = (v) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const stable = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && !/\d{4,}|:/.test(el.id) && unique('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy', 'name', 'aria-label', 'autocomplete', 'type', 'href', 'placeholder', 'title']) {
      const v = el.getAttribute(a);
      if (!v || v.length > 150) continue;
      if (a === 'type' && !['email', 'password', 'submit', 'tel'].includes(v)) continue;
      if (a === 'href' && /^javascript:|^#$/.test(v)) continue;
      const s = tag + '[' + a + '="' + q(v) + '"]';
      if (unique(s)) return s;
    }
    const parts = [];
    let e = el;
    while (e && e.nodeType === 1 && parts.length < 7) {
      if (e.id && !/\d{4,}|:/.test(e.id)) { parts.unshift('#' + CSS.escape(e.id)); break; }
      let p = e.tagName.toLowerCase();
      const sib = e.parentElement ? Array.from(e.parentElement.children).filter((c) => c.tagName === e.tagName) : [];
      if (sib.length > 1) p += ':nth-of-type(' + (sib.indexOf(e) + 1) + ')';
      parts.unshift(p);
      e = e.parentElement;
    }
    return parts.join(' > ');
  };
  document.querySelectorAll('[data-beraced-idx]').forEach((e) => e.removeAttribute('data-beraced-idx'));
  const out = [];
  let i = 0;
  for (const el of document.querySelectorAll(SEL)) {
    if (i >= 150) break;
    if (!visible(el) || el.disabled) continue;
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type') || undefined;
    let text = el.getAttribute('aria-label') || '';
    if (!text && (tag === 'input' || tag === 'textarea' || tag === 'select')) {
      const lab = el.labels && el.labels[0] ? el.labels[0].innerText : '';
      text = lab || el.getAttribute('placeholder') || el.getAttribute('name') || '';
      if (tag === 'input' && (type === 'submit' || type === 'button')) text = el.value || text;
      if (type === 'checkbox' || type === 'radio') text += el.checked ? ' (checked)' : ' (not checked)';
    }
    if (!text) text = el.innerText || el.getAttribute('title') || el.getAttribute('alt') || '';
    if (!text && tag === 'a') text = el.getAttribute('href') || '';
    el.setAttribute('data-beraced-idx', String(i));
    out.push({ i, tag, role: el.getAttribute('role') || undefined, type, text: text.replace(/\s+/g, ' ').trim().slice(0, 100), selector: stable(el) });
    i++;
  }
  return { url: location.href, title: document.title, elements: out };
})()`;
