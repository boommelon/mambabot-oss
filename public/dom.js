// Small DOM helpers shared by every page module.
import { icon } from './icons.js';

/** `<tag class="cls">text</tag>`; text left out (or null) leaves the element empty. */
export function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

/** A button showing only an icon, labelled for screen readers and on hover. */
export function iconButton(name, label, cls = 'icon-btn act') {
  const b = el('button', cls);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.title = label;
  b.append(icon(name));
  return b;
}
