// The pieces of the interface.

// h('button', { class: 'x', onclick: f }, 'text', child, ...): text is always text, never markup
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'value') node.value = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

const ICONS = {
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  hide: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM4 4l16 16', plus: 'M12 5v14M5 12h14', paste: 'M8 5H5v16h14V5h-3M8 3h8v4H8zM9 13l3 3 3-3M12 10v6', lock: 'M5 11h14v9H5zM8 11V7a4 4 0 0 1 8 0v4',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5', close: 'M6 6l12 12M18 6L6 18',
  open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6', check: 'M5 13l4 4L19 7', next: 'M9 5l7 7-7 7', key: 'M15 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM11.5 12.5L4 20M7 17l3 3',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4', save: 'M12 4v11M7 10l5 5 5-5M5 20h14', search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L21 21',
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
export const iconButton = (name, label, onclick, props = {}) =>
  h('button', { type: 'button', class: 'icon', 'aria-label': label, title: label, onclick, ...props }, icon(name));
export const link = (href, ...body) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...body);

let count = 0;
/** a labelled input; hint is shown under it */
export function field(label, props = {}, hint, side) {
  const id = props.id ?? `f${++count}`;
  const tag = props.rows ? 'textarea' : props.options ? 'select' : 'input';
  const { options, ...rest } = props;
  const input = h(tag, { autocomplete: 'off', ...rest, id, 'aria-describedby': hint ? `${id}-hint` : undefined },
    options?.map(([value, text]) => h('option', { value }, text)));
  if (options && props.value !== undefined) input.value = props.value;
  const hintNode = hint && h('small', { id: `${id}-hint` }, hint);
  const node = h('div', { class: 'field' }, h('label', { for: id }, label),
    side ? h('div', { class: 'join' }, input, side(input)) : input, hintNode);
  return Object.assign(node, { input, hint: hintNode });
}

/** the button that shows and hides a password input */
export function reveal(input) {
  const button = iconButton('eye', 'Show', () => button.set(input.type === 'password'), { 'aria-pressed': 'false' });
  button.set = shown => {
    input.type = shown ? 'text' : 'password';
    button.replaceChildren(icon(shown ? 'hide' : 'eye'));
    button.setAttribute('aria-pressed', String(shown));
    button.title = shown ? 'Hide' : 'Show';
  };
  return button;
}

/** a form whose submit shows its progress and its error */
export function form(props, body, action, submit, busy = 'Working…') {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { class: 'main' }, action);
  const node = h('form', { novalidate: true, ...props, async onsubmit(event) {
    event.preventDefault();
    if (button.disabled) return;
    error.hidden = true;
    button.disabled = true;
    button.textContent = busy;
    try { await submit(node); } catch (e) { node.fail(e); } finally {
      button.disabled = false;
      button.textContent = action;
    }
  } }, body, error, h('div', { class: 'actions' }, button));
  // an answered error goes away
  const answered = e => { if (!error.contains(e.target) && e.target !== button) error.hidden = true; };
  node.addEventListener('input', answered);
  node.addEventListener('click', answered);
  node.fail = e => {
    error.replaceChildren(e.message, ...(e.actions ?? []));
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  };
  return Object.assign(node, { actions: node.lastChild });
}

/** a sheet over the page; dirty() asks before closing it with changes */
export function dialog(title, body, { dirty, locked } = {}) {
  const ask = h('div', { class: 'ask', role: 'alert', hidden: true }, h('span', {}, 'Discard your changes?'),
    h('button', { type: 'button', class: 'danger', onclick: () => node.close() }, 'Discard'),
    h('button', { type: 'button', onclick() { ask.hidden = true; } }, 'Keep editing'));
  const leave = () => {
    if (locked?.()) return;
    if (!dirty?.() || !ask.hidden) return node.close();
    ask.hidden = false;
    ask.scrollIntoView({ block: 'nearest' });
  };
  const node = h('dialog', { 'aria-label': title,
    onclose(e) { if (e.target === node) node.remove(); },
    oncancel(e) { if (e.target === node && locked?.()) e.preventDefault(); else if (e.target === node && dirty?.() && ask.hidden) { e.preventDefault(); leave(); } },
    onmousedown(e) { if (e.target === node) { const r = node.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) leave(); } } },
  h('header', {}, h('h2', {}, title), iconButton('close', 'Close', leave)), ask, body);
  document.body.append(node);
  node.showModal();
  return node;
}

let toastTimer;
export function toast(message, action) {
  document.querySelector('.toast')?.remove();
  const node = h('div', { class: 'toast', role: 'status' }, message,
    action && h('button', { type: 'button', onclick() { node.remove(); action.run(); } }, action.label));
  ([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(node);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), action ? 8000 : 3500);
}

/** a button asking for a second press before it acts */
export function sure(label, question, act, cls = 'danger') {
  const button = h('button', { type: 'button', class: cls, async onclick() {
    if (button.dataset.armed) { button.disabled = true; try { await act(); } finally { button.disabled = false; } return; }
    button.dataset.armed = '1';
    button.textContent = question;
    setTimeout(() => { delete button.dataset.armed; button.textContent = label; }, 5000);
  } }, label);
  return button;
}

export function saveFile(bytes, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
