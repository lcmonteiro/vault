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

let count = 0;
/** a labelled input; hint is shown under it */
export function field(label, props = {}, hint, side) {
  const id = props.id ?? `f${++count}`;
  const tag = props.rows ? 'textarea' : props.options ? 'select' : 'input';
  const { options, ...rest } = props;
  const input = h(tag, { autocomplete: 'off', ...rest, id, 'aria-describedby': hint ? `${id}-hint` : undefined },
    options?.map(([value, text]) => h('option', { value }, text)));
  if (options && props.value !== undefined) input.value = props.value;
  const node = h('div', { class: 'field' }, h('label', { for: id }, label),
    side ? h('div', { class: 'join' }, input, side(input)) : input,
    hint && h('small', { id: `${id}-hint` }, hint));
  return Object.assign(node, { input });
}

export const reveal = input => {
  const button = h('button', { type: 'button', class: 'quiet', 'aria-pressed': 'false', onclick() {
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    button.textContent = hidden ? 'Hide' : 'Show';
    button.setAttribute('aria-pressed', String(hidden));
  } }, 'Show');
  return button;
};
