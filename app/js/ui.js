// The interface: setup, lock, entries and settings.
import { hex } from './bytes.js';
import { Codec } from './codec.js';
import { createStamp } from './crypto.js';
import { field, h, reveal } from './dom.js';
import { DEFAULT_PATH, nameOf, normalize, openHost, PROVIDERS, serverOf } from './hosts.js';
import { framesPerShare, PIECES } from './shares.js';
import { Store } from './store.js';
import { minNeeded, problem, Vault } from './vault.js';

const LOCK_AFTER = 5 * 60_000, CLEAR_CLIPBOARD = 30_000, MIN_PASSPHRASE = 12;
const MARKS = { github: 'GH', gitlab: 'GL', gitea: 'GT' };

let root, open, store, demo, codec;
let vault = null, passphrase = '', query = '', lastUse = Date.now(), installPrompt = null, toastTimer, clipTimer;

/** demo: { open, store, passphrase, banner(render) } replaces the repositories and the device */
export async function start(options = {}) {
  demo = options.demo;
  open = demo?.open ?? openHost;
  store = demo?.store ?? new Store();
  root = document.getElementById('app');
  try {
    codec = await Codec.load(options.wasm ?? await (await fetch('codec-share.wasm')).arrayBuffer());
  } catch (error) {
    root.replaceChildren(h('main', { class: 'gate' }, h('h1', {}, 'Split Vault'),
      h('p', { role: 'alert' }, `The app could not start: ${error.message}`)));
    return;
  }
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { expire(); lastUse = Date.now(); }, true);
  setInterval(expire, 10_000);
  addEventListener('visibilitychange', expire);
  addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; if (vault) home(); });
  if (demo?.passphrase) await unlock(demo.passphrase);
  else store.exists ? gate() : welcome();
}

function expire() { if (vault && Date.now() - lastUse > LOCK_AFTER) lock(); }

function lock() {
  vault = null; passphrase = ''; query = '';
  document.querySelectorAll('dialog').forEach(d => d.remove());
  gate();
}

function show(...nodes) {
  root.replaceChildren(...nodes.filter(Boolean));
  root.querySelector('[autofocus]')?.focus();
}

function toast(message) {
  document.querySelector('.toast')?.remove();
  const node = h('div', { class: 'toast', role: 'status' }, message);
  (document.querySelector('dialog[open]') ?? document.body).append(node);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 4000);
}

/** a form whose submit shows its progress and its error */
function form(props, body, action, submit) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { class: 'main' }, action);
  const node = h('form', { ...props, async onsubmit(event) {
    event.preventDefault();
    if (button.disabled) return;
    error.hidden = true;
    button.disabled = true;
    button.textContent = 'Working…';
    try { await submit(node); } catch (e) {
      error.replaceChildren(e.message, ...(e.actions ?? []));
      error.hidden = false;
      error.scrollIntoView?.({ block: 'nearest' });
    } finally {
      button.disabled = false;
      button.textContent = action;
    }
  } }, body, error, h('div', { class: 'actions' }, button));
  return Object.assign(node, { actions: node.lastChild });
}

function dialog(title, ...body) {
  const node = h('dialog', { 'aria-label': title, onclose() { node.remove(); } },
    h('header', {}, h('h2', {}, title), h('button', { type: 'button', class: 'quiet', onclick: () => node.close() }, 'Close')), body);
  document.body.append(node);
  node.showModal();
  return node;
}

/** a button asking for a second press before it acts */
function sure(label, question, act, cls = 'danger') {
  const button = h('button', { type: 'button', class: cls, async onclick() {
    if (button.dataset.armed) { button.disabled = true; try { await act(); } finally { button.disabled = false; } return; }
    button.dataset.armed = '1';
    button.textContent = question;
    setTimeout(() => { delete button.dataset.armed; button.textContent = label; }, 5000);
  } }, label);
  return button;
}

const brand = () => h('span', { class: 'brand' }, 'Split Vault');

// ---------------------------------------------------------------------------------------
// setup
// ---------------------------------------------------------------------------------------
function welcome() {
  show(h('main', { class: 'gate' }, h('h1', {}, 'Split Vault'),
    h('p', {}, 'Your credentials are encrypted, stamped and cut into shares. Each share goes to a private repository on a different provider, and none of them can read or rebuild the vault.'),
    h('div', { class: 'choices' },
      h('button', { class: 'main', onclick: () => setup(true) }, 'Create a vault'),
      h('button', { onclick: () => setup(false) }, 'Open my vault on this device'))));
}

function setup(fresh) {
  let stamp = fresh ? createStamp(codec) : null, saved = false;
  const first = field('Passphrase', { type: 'password', autocomplete: fresh ? 'new-password' : 'current-password', required: true },
    fresh ? `At least ${MIN_PASSPHRASE} characters. It cannot be recovered or changed.` : 'The one used to create the vault.', reveal);
  const again = fresh && field('Passphrase again', { type: 'password', autocomplete: 'new-password', required: true });
  const hosts = hostsEditor([], undefined, fresh);
  const stampNote = h('p', { class: 'note' });
  const stampBox = fresh
    ? h('button', { type: 'button', onclick() { saveStamp(stamp); saved = true; stampNote.textContent = 'Downloaded. Keep it away from these repositories.'; } }, 'Download the stamp file')
    : h('input', { type: 'file', id: 'stamp-file', 'aria-label': 'Stamp file', async onchange(event) {
      const bytes = new Uint8Array(await event.target.files[0]?.arrayBuffer() ?? 0);
      stamp = bytes.length === codec.stampSize ? bytes : null;
      stampNote.textContent = stamp ? 'Stamp loaded.' : 'This is not a stamp file.';
    } });
  const node = form({ class: 'setup' }, [
    h('section', {}, h('h2', {}, 'Repositories'),
      h('p', {}, fresh ? 'Use private repositories on different providers. Three, with any two opening the vault, survives losing one.' : 'Add every repository this vault uses.'), hosts.node),
    h('section', {}, h('h2', {}, 'Stamp'),
      h('p', {}, fresh ? 'One random file, the same for all your devices. Without it nothing opens, so keep a copy.' : 'The stamp file saved when the vault was created.'), stampBox, stampNote),
    h('section', {}, h('h2', {}, 'Passphrase'), first, again),
  ], fresh ? 'Create the vault' : 'Open the vault', async () => {
    const pass = first.input.value;
    if (fresh && pass.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters in the passphrase.`);
    if (fresh && pass !== again.input.value) throw new Error('The two passphrases are different.');
    if (!stamp) throw new Error('Choose the stamp file.');
    if (fresh && !saved) throw new Error('Download the stamp file first: it is the only copy outside this device.');
    const configs = hosts.configs();
    const next = new Vault({ codec, configs, passphrase: pass, stamp, open });
    if (fresh) await next.create(hosts.needed());
    await next.load();
    if (next.current.total !== configs.length) throw new Error(`This vault uses ${next.current.total} repositories, you added ${configs.length}.`);
    await store.save({ configs, stamp }, pass);
    navigator.storage?.persist?.().catch(() => {});
    vault = next; passphrase = pass; lastUse = Date.now();
    home();
  });
  node.actions.append(h('button', { type: 'button', class: 'quiet', onclick: welcome }, 'Back'));
  show(h('main', { class: 'page' }, brand(), h('h1', {}, fresh ? 'Create a vault' : 'Open my vault'), node));
}

function saveStamp(stamp) {
  const url = URL.createObjectURL(new Blob([stamp], { type: 'application/octet-stream' }));
  h('a', { href: url, download: 'vault.stamp' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** the list of repositories, with a form to add and change them */
function hostsEditor(initial, initialNeeded, choose = true) {
  let configs = [...initial], needed = initialNeeded;
  const node = h('div', { class: 'hosts' });
  const draw = editing => {
    const least = minNeeded(configs.length);
    if (needed === undefined || needed > configs.length || needed < least) needed = least;
    node.replaceChildren(
      h('ul', {}, configs.map(c => h('li', {}, h('span', { class: 'mark' }, MARKS[c.type]),
        h('span', { class: 'grow' }, h('strong', {}, c.repo), h('small', {}, `${serverOf(c)}, ${c.path}`)),
        h('button', { type: 'button', class: 'quiet', 'aria-label': `Change ${c.repo}`, onclick: () => draw(c) }, 'Change'),
        h('button', { type: 'button', class: 'quiet', 'aria-label': `Remove ${c.repo}`, onclick() { configs = configs.filter(x => x !== c); draw(); } }, 'Remove')))),
      editing !== undefined ? hostForm(editing) : h('button', { type: 'button', onclick: () => draw(null) }, 'Add a repository'),
      choose && configs.length > 1 ? field('Repositories needed to open', { onchange: e => { needed = +e.target.value; },
        value: needed, options: Array.from({ length: configs.length - least + 1 }, (_, i) => [least + i, `${least + i} of ${configs.length}`]) },
      configs.length === 2 ? 'With two repositories both are needed: losing one loses the vault. A third protects from that.'
        : 'Always more than half, so two devices cannot save different versions.') : '');
  };
  const hostForm = config => {
    const note = h('small'), message = h('p', { class: 'error', role: 'alert', hidden: true });
    const type = field('Provider', { value: config?.type ?? 'github', options: Object.entries(PROVIDERS).map(([k, p]) => [k, p.label]), onchange: () => adapt(true) });
    const url = field('Server', { type: 'url', value: config?.url ?? '', inputmode: 'url' });
    const repo = field('Repository', { value: config?.repo ?? '', placeholder: 'owner/name', autocapitalize: 'none', spellcheck: 'false' });
    const token = field('Access token', { type: 'password', placeholder: config ? 'Leave empty to keep it' : undefined }, undefined, reveal);
    const path = field('File in the repository', { value: config?.path ?? DEFAULT_PATH, autocapitalize: 'none', spellcheck: 'false' });
    const adapt = changed => {
      const p = PROVIDERS[type.input.value];
      url.hidden = !!p.fixed;
      if (changed || !url.input.value) url.input.value = p.url;
      note.textContent = p.token;
    };
    token.append(note);
    adapt(false);
    const add = h('button', { type: 'button', class: 'main', async onclick() {
      message.hidden = true; add.disabled = true;
      try {
        const next = normalize({ id: config?.id, type: type.input.value, url: url.input.value, repo: repo.input.value,
          path: path.input.value, token: token.input.value || config?.token });
        // the same place with a new token keeps its id; another place is another host
        if (config && ['type', 'url', 'repo', 'path'].some(k => next[k] !== config[k])) next.id = crypto.randomUUID();
        await open(next).check?.();
        configs = config ? configs.map(c => (c === config ? next : c)) : [...configs, next];
        draw();
      } catch (error) { message.textContent = error.message; message.hidden = false; add.disabled = false; }
    } }, config ? 'Check and change' : 'Check and add');
    // not a <form>: it lives inside one
    return h('fieldset', { onkeydown(e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); add.click(); } } },
      h('legend', {}, config ? 'Change the repository' : 'New repository'), type, url, repo, token, path, message,
      h('div', { class: 'actions' }, add, h('button', { type: 'button', class: 'quiet', onclick: () => draw() }, 'Cancel')));
  };
  draw(initial.length ? undefined : null);
  return { node, configs: () => configs, needed: () => needed };
}

// ---------------------------------------------------------------------------------------
// lock
// ---------------------------------------------------------------------------------------
async function unlock(pass) {
  const device = await store.load(pass);
  if (!device) throw new Error('Wrong passphrase.');
  const next = new Vault({ codec, ...device, passphrase: pass, open });
  // the settings must stay reachable when the repositories do not answer (an expired token)
  let failure = null;
  try { await next.load(); } catch (error) { failure = error; }
  vault = next; passphrase = pass; lastUse = Date.now();
  home(failure);
}

function gate() {
  const pass = field('Passphrase', { type: 'password', autocomplete: 'current-password', required: true, autofocus: true,
    value: demo?.hint }, demo && 'Filled in for this demo.', reveal);
  show(h('main', { class: 'gate' }, h('h1', {}, 'Split Vault'),
    form({}, pass, 'Unlock', () => unlock(pass.input.value)),
    !demo && sure('Forget this device', 'Press again to forget. You need the stamp file to come back.', () => { store.clear(); welcome(); }, 'link')));
}

// ---------------------------------------------------------------------------------------
// entries
// ---------------------------------------------------------------------------------------
function home(failure) {
  const { current } = vault;
  const list = h('ul', { class: 'entries' });
  const draw = () => list.replaceChildren(...rows());
  const notice = failure ? h('div', { class: 'notice', role: 'alert' }, h('p', {}, failure.message))
    : vault.newer ? h('div', { class: 'notice', role: 'alert' }, h('p', {}, 'A newer save exists that cannot be opened from here, so this may be an older version. If you changed the repositories on another device, update them in Settings.')) : null;
  show(
    h('div', { class: 'top' },
      h('header', {}, brand(), h('nav', {},
        installPrompt && h('button', { async onclick() { const p = installPrompt; installPrompt = null; await p.prompt(); home(failure); } }, 'Install'),
        h('button', { onclick: settings }, 'Settings'), h('button', { onclick: lock }, 'Lock'))),
      h('div', { class: 'envelopes' }, vault.configs.map(envelope)),
      h('p', { class: 'rule' }, current ? `Any ${current.needed} of these ${current.total} open the vault. Each holds ${framesPerShare(current.needed)} frames of the ${PIECES} needed.` : 'The vault is not open.')),
    demo?.panel?.(reload),
    h('main', { class: 'list' }, notice,
      h('div', { class: 'tools' },
        h('input', { type: 'search', id: 'search', placeholder: 'Search', 'aria-label': 'Search', value: query, oninput(e) { query = e.target.value; draw(); } }),
        h('button', { class: 'quiet', onclick: event => reload(event.target) }, 'Reload'),
        current && h('button', { class: 'main', onclick: () => edit(null) }, 'Add')),
      list));
  draw();
}

async function reload(button) {
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.textContent = 'Reading…'; }
  const mine = vault;
  let failure = null;
  try { await mine.load(); } catch (error) {
    failure = error;
    mine.entries = []; mine.current = null;
  }
  if (vault === mine) home(failure);
}

function envelope(config) {
  const s = vault.status.get(config.id) ?? { ok: false, message: 'no answer' };
  return h('button', { class: `envelope ${s.ok ? '' : 'off'}`, onclick: () => peek(config, s) },
    h('span', { class: 'stamp', 'aria-hidden': 'true' }, s.index ?? '–'),
    h('strong', {}, nameOf(config)), h('small', {}, s.message));
}

function peek(config, s) {
  const rows = [['Repository', config.repo], ['File', config.path],
    ...(s.index ? [['Share', `${s.index} of ${vault.current?.total ?? '?'}`], ['Frames', `${s.frames}, and ${s.pieces} are needed`], ['Save number', s.revision], ['Size', `${s.size} bytes`]] : [['State', s.message]])];
  dialog(`What ${nameOf(config)} sees`,
    h('dl', {}, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))])),
    s.peek && [h('pre', {}, hex(s.peek).replace(/(..)/g, '$1 ')), h('p', {}, 'The start of the first frame. No names, no count of entries, and one share alone does not even give the encrypted vault.')]);
}

function rows() {
  const q = query.trim().toLowerCase();
  const found = vault.entries.filter(e => [e.name, e.user, e.url].some(x => x?.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!found.length) return [h('li', { class: 'empty' }, q ? 'Nothing matches.' : vault.current ? 'No credentials yet. Add the first one.' : 'Nothing to show until enough repositories answer.')];
  return found.map(e => h('li', {},
    h('button', { class: 'entry', onclick: () => edit(e) }, h('strong', {}, e.name), h('small', {}, e.user || e.url || '')),
    e.user && h('button', { class: 'quiet', 'aria-label': `Copy user of ${e.name}`, onclick: () => copy(e.user, 'User copied.') }, 'User'),
    e.pass && h('button', { class: 'quiet', 'aria-label': `Copy password of ${e.name}`, onclick: () => copy(e.pass, 'Password copied, cleared in 30 seconds.', true) }, 'Password')));
}

async function copy(value, message, secret) {
  clearTimeout(clipTimer);
  try {
    await navigator.clipboard.writeText(value);
    toast(message);
    if (secret) clipTimer = setTimeout(() => navigator.clipboard.writeText('').catch(() => {}), CLEAR_CLIPBOARD);
  } catch { toast('The browser did not allow the copy.'); }
}

export function generate(size = 20) {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!#$%&*+-=?@_';
  const limit = 256 - (256 % chars.length);
  let out = '';
  while (out.length < size)
    for (const b of crypto.getRandomValues(new Uint8Array(size))) if (b < limit && out.length < size) out += chars[b % chars.length];
  return out;
}

/** saves, asking before writing over a newer version that does not open from here */
async function save(change, options, after) {
  const mine = vault;
  try { await mine.save(change, options); } catch (error) {
    if (error.kind === 'newer') error.actions = [h('button', { type: 'button', class: 'danger', async onclick(e) {
      const box = e.target.parentNode;
      e.target.disabled = true;
      try { await save(change, { ...options, force: true }, after); } catch (again) { box.textContent = again.message; }
    } }, 'Save over it')];
    throw error;
  }
  if (vault !== mine) return;
  await after?.();
  home();
  const late = [...mine.status.values()].filter(s => !s.ok).length;
  toast(late ? `Saved. ${late} ${late === 1 ? 'repository' : 'repositories'} did not take it and will catch up on the next save.` : 'Saved to every repository.');
}

function edit(entry) {
  const name = field('Name', { value: entry?.name, required: true, autofocus: !entry });
  const user = field('User', { value: entry?.user, autocapitalize: 'none', spellcheck: 'false' });
  const pass = field('Password', { type: 'password', autocomplete: 'new-password', value: entry?.pass, spellcheck: 'false' }, undefined, input => [reveal(input),
    h('button', { type: 'button', class: 'quiet', onclick(e) { input.value = generate(); if (input.type === 'password') e.target.previousSibling.click(); } }, 'Generate')]);
  const url = field('Website', { value: entry?.url, inputmode: 'url', autocapitalize: 'none' });
  const note = field('Notes', { value: entry?.note, rows: 3 });
  const id = entry?.id ?? crypto.randomUUID();
  const node = form({}, [name, user, pass, url, note], 'Save', () => {
    const next = { id, name: name.input.value.trim(), user: user.input.value, pass: pass.input.value, url: url.input.value.trim(), note: note.input.value };
    if (!next.name) throw new Error('Give it a name.');
    return save(entries => [...entries.filter(e => e.id !== id), next], undefined, () => box.close());
  });
  if (entry) node.actions.append(sure('Delete', 'Press again to delete', () =>
    save(entries => entries.filter(e => e.id !== id), undefined, () => box.close()).catch(error => {
      const p = node.querySelector('.error');
      p.replaceChildren(error.message, ...(error.actions ?? [])); p.hidden = false;
    })));
  const box = dialog(entry ? entry.name : 'New credential', node);
}

// ---------------------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------------------
function settings() {
  const mine = vault;
  const hosts = hostsEditor(mine.configs, mine.current?.needed);
  const node = form({}, hosts.node, 'Save repositories', async () => {
    const configs = hosts.configs(), needed = hosts.needed();
    const reason = problem(configs, needed);
    if (reason) throw new Error(reason);
    const keep = async () => { await store.save({ configs, stamp: mine.stamp }, passphrase); box.close(); };
    // new tokens for the same places need no new shares, and may be what lets the vault open
    const same = configs.length === mine.configs.length && configs.every(c => mine.configs.some(m => m.id === c.id));
    if (!same || (mine.current && needed !== mine.current.needed)) return save(e => e, { configs, needed }, keep);
    mine.configs = configs;
    await keep();
    await reload();
  });
  const box = dialog('Settings', h('h3', {}, 'Repositories'), node,
    h('h3', {}, 'Stamp'),
    h('p', {}, demo ? 'In the app, this downloads the stamp file. You need it with the passphrase to open the vault on another device.' : 'You need this file and the passphrase to open the vault on another device. Keep it away from the repositories.'),
    h('button', { type: 'button', disabled: !!demo, onclick: () => saveStamp(mine.stamp) }, 'Download the stamp file'),
    !demo && [h('h3', {}, 'This device'), h('p', {}, 'Forgetting removes the tokens and the stamp from this browser. The repositories keep the vault.'),
      sure('Forget this device', 'Press again to forget', () => { store.clear(); lock(); welcome(); })]);
}
