// The interface: lock, entries and settings.
import { hex } from './bytes.js';
import { Codec } from './codec.js';
import { repositories } from './connect.js';
import { dialog, field, form, h, icon, iconButton, link, reveal, saveFile, sure, toast } from './dom.js';
import { MAX_FILE } from './files.js';
import { nameOf, openHost } from './hosts.js';
import { setup } from './setup.js';
import { framesPerShare, PIECES } from './shares.js';
import { Store } from './store.js';
import { problem, Vault } from './vault.js';

const LOCK_AFTER = 5 * 60_000, CLEAR_CLIPBOARD = 30_000, FRESH = 60_000;

let root, open, store, demo, codec, kind = 'all', working = false;
let vault = null, passphrase = '', query = '', lastUse = Date.now(), lastRead = 0, installPrompt = null, clipTimer;

/** demo: { open, store, passphrase, panel(reload) } replaces the repositories and the device */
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
  document.addEventListener('visibilitychange', () => { expire(); refresh(); });
  addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; if (vault && !busy()) home(); });
  if (demo?.passphrase) await unlock(demo.passphrase);
  else store.exists ? gate() : welcome();
}

const busy = () => !!document.querySelector('dialog[open]');

function expire() { if (vault && !working && Date.now() - lastUse > LOCK_AFTER) lock(); }

/** back in the app after a while: another device may have saved */
async function refresh() {
  if (document.hidden || !vault || busy() || Date.now() - lastRead < FRESH) return;
  const mine = vault;
  lastRead = Date.now();
  try { await mine.load(); } catch { return; }
  if (vault === mine && !busy() && document.activeElement?.id !== 'search') home();
}

function lock() {
  vault = null; passphrase = ''; query = ''; kind = 'all';
  store.forgetKey?.();
  document.querySelectorAll('dialog, .toast').forEach(d => d.remove());
  gate();
}

function show(...nodes) {
  root.replaceChildren(...nodes.filter(Boolean));
  scrollTo(0, 0);
  root.querySelector('[autofocus]')?.focus();
}

function enter(next, pass) {
  vault = next; passphrase = pass; lastUse = lastRead = Date.now();
}

// ---------------------------------------------------------------------------------------
// welcome and lock
// ---------------------------------------------------------------------------------------
const app = () => ({ codec, open, store, show, cancel: welcome, finish(next, pass) { enter(next, pass); home(); } });

function welcome() {
  show(h('main', { class: 'gate' },
    h('div', { class: 'art', 'aria-hidden': 'true' }, [1, 2, 3].map(i => h('span', {}, h('span', { class: 'stamp' }, i)))),
    h('h1', {}, 'Split Vault'),
    h('p', {}, 'Your credentials, encrypted and split between providers. None of them can read or rebuild the vault.'),
    h('div', { class: 'choices' },
      h('button', { class: 'main', onclick: () => setup(app(), true) }, 'Create a vault'),
      h('button', { onclick: () => setup(app(), false) }, 'I already have one'))));
}

async function unlock(pass) {
  const device = await store.load(pass);
  if (!device) throw new Error('Wrong passphrase.');
  if (device.setup) return setup(app(), device.setup.fresh, device, pass);
  const next = new Vault({ codec, ...device, passphrase: pass, open });
  // the settings must stay reachable when the repositories do not answer (an expired token)
  let failure = null;
  try { await next.load(); } catch (error) { failure = error; }
  enter(next, pass);
  home(failure);
}

function gate() {
  const pass = field('Passphrase', { type: 'password', autocomplete: 'current-password', autofocus: true, value: demo?.hint },
    demo && 'Filled in for this demo.', reveal);
  show(h('main', { class: 'gate' }, h('h1', {}, 'Split Vault'),
    form({}, pass, 'Unlock', () => unlock(pass.input.value), 'Opening…'),
    !demo && sure('Forget this device', 'Press again to forget. You need the stamp file to come back.', () => { store.clear(); welcome(); }, 'link')));
}

// ---------------------------------------------------------------------------------------
// entries
// ---------------------------------------------------------------------------------------
function home(failure) {
  const { current } = vault;
  const list = h('ul', { class: 'entries' });
  const draw = () => list.replaceChildren(...rows());
  const notice = failure
    ? h('div', { class: 'notice', role: 'alert' }, h('p', {}, failure.message), h('div', { class: 'actions' },
      h('button', { onclick: e => reload(e.target) }, 'Try again'), h('button', { onclick: settings }, 'Check the repositories')))
    : vault.newer ? h('div', { class: 'notice', role: 'alert' }, h('p', {}, 'This may be an older version: a newer save cannot be opened from here. If you changed the repositories on another device, change them here too.'),
      h('div', { class: 'actions' }, h('button', { onclick: settings }, 'Check the repositories'))) : null;
  const many = vault.entries.length, files = vault.entries.filter(isFile).length;
  if (!files || files === many) kind = 'all';
  show(
    h('div', { class: 'top' },
      h('header', {}, h('span', { class: 'brand' }, 'Split Vault'), h('nav', {},
        installPrompt && h('button', { async onclick() { const p = installPrompt; installPrompt = null; await p.prompt(); home(failure); } }, 'Install'),
        iconButton('refresh', 'Reload', e => reload(e.currentTarget)),
        iconButton('settings', 'Settings', settings), iconButton('lock', 'Lock', lock))),
      h('button', { class: 'envelopes', 'aria-label': 'Providers', onclick: providers }, vault.configs.map(c => {
        const s = vault.status.get(c.id);
        return h('span', { class: s?.ok ? 'envelope' : 'envelope off' }, h('span', { class: 'stamp' }, s?.index ?? '–'),
          h('span', {}, h('strong', {}, nameOf(c)), h('small', {}, s?.message ?? 'no answer')));
      }))),
    demo?.panel?.(reload),
    h('main', { class: 'list' }, notice,
      many > 0 && h('div', { class: 'search' }, icon('search'),
        h('input', { type: 'search', id: 'search', placeholder: `Search ${many} ${many === 1 ? 'item' : 'items'}`, 'aria-label': 'Search', value: query, oninput(e) { query = e.target.value; draw(); } })),
      files > 0 && files < many && h('div', { class: 'kinds', role: 'group', 'aria-label': 'Show' }, [['all', 'All'], ['login', 'Credentials'], ['file', 'Files']].map(([id, label]) =>
        h('button', { class: 'kind', 'aria-pressed': String(kind === id), onclick(e) { kind = id; for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target)); draw(); } }, label))),
      list,
      current && many > 0 && h('button', { class: 'main add', onclick: add }, icon('plus'), 'Add')));
  draw();
}

async function reload(button) {
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.classList.add('spin'); }
  const mine = vault;
  let failure = null;
  try { await mine.load(); } catch (error) { failure = error; mine.entries = []; mine.current = null; }
  lastRead = Date.now();
  if (vault === mine) home(failure);
}

function providers() {
  const { current } = vault;
  dialog('Providers', [
    h('p', {}, current ? `Any ${current.needed} of these ${current.total} open the vault. Each one holds ${framesPerShare(current.needed)} frames, and it takes ${PIECES}.` : 'The vault is not open.'),
    h('ul', { class: 'providers' }, vault.configs.map(c => {
      const s = vault.status.get(c.id) ?? { ok: false, message: 'no answer' };
      return h('li', {}, h('span', { class: s.ok ? 'stamp' : 'stamp off' }, s.index ?? '–'),
        h('div', { class: 'grow' }, h('strong', {}, nameOf(c)), h('small', {}, `${c.repo}, ${s.message}`),
          s.peek && h('details', {}, h('summary', {}, 'What it sees'),
            h('p', {}, `${s.size} bytes in ${c.path}, save number ${s.revision}. This is how they start:`), h('pre', {}, hex(s.peek.slice(0, 48)).replace(/(..)/g, '$1 ')))));
    })),
    h('button', { type: 'button', onclick(e) { e.target.closest('dialog').close(); settings(); } }, 'Change the repositories')]);
}

const isFile = entry => entry.kind === 'file';
const sizeOf = n => (n < 1000 ? `${n} bytes` : n < 1e6 ? `${Math.round(n / 1000)} KB` : `${(n / 1e6).toFixed(1)} MB`);

function add() {
  const close = e => e.target.closest('dialog').close();
  dialog('Add', [
    h('button', { type: 'button', class: 'slot', onclick(e) { close(e); edit(null); } }, h('span', { class: 'letter' }, icon('key')),
      h('span', { class: 'grow' }, h('strong', {}, 'Credential'), h('small', {}, 'User, password, website and notes'))),
    filePicker('slot', e => close(e), [h('span', { class: 'letter' }, icon('file')),
      h('span', { class: 'grow' }, h('strong', {}, 'Files'), h('small', {}, 'Documents, photos or anything else, up to 10 MB each'))])]);
}

/** a button that opens the file chooser of the device */
function filePicker(cls, chosen, body) {
  const input = h('input', { type: 'file', multiple: true, class: 'hidden', 'aria-label': 'Choose files', onchange(e) {
    const files = [...input.files];
    chosen(e);
    if (files.length) upload(files);
  } });
  return h('label', { class: cls }, body, input);
}

async function upload(files) {
  const large = files.find(f => f.size > MAX_FILE);
  if (large) return toast(`${large.name} has ${sizeOf(large.size)}. The limit is 10 MB.`);
  const status = h('p', { role: 'status' }, 'Reading…'), error = h('p', { class: 'error', role: 'alert', hidden: true });
  const bar = h('progress', { max: files.length, 'aria-label': 'Progress' });
  const box = dialog(files.length === 1 ? 'Adding a file' : `Adding ${files.length} files`, [status, bar, error], { locked: () => working });
  const progress = (n, name) => { status.textContent = `Encrypting and sending ${name}. Keep the app open.`; if (files.length > 1) bar.value = n - 1; };
  working = true;
  try {
    const read = await Promise.all(files.map(async f => ({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) })));
    // a moment to draw the sheet: coding a large file keeps the page busy
    await new Promise(done => setTimeout(done, 60));
    await commit(options => vault.addFiles(read, { ...options, progress }), () => { working = false; box.close(); },
      { message: files.length === 1 ? 'File added to every provider.' : `${files.length} files added to every provider.` });
  } catch (e) {
    status.hidden = bar.hidden = true;
    error.replaceChildren(e.message, ...(e.actions ?? []));
    error.hidden = false;
  } finally { working = false; lastUse = Date.now(); }
}

const initial = name => [...name.trim()][0]?.toUpperCase() ?? '?';

function rows() {
  const q = query.trim().toLowerCase();
  if (!vault.current) return [];
  if (!vault.entries.length) return [h('li', { class: 'empty' }, h('h2', {}, 'Your vault is ready'), h('p', {}, 'Everything you add is encrypted here, before it is sent.'),
    h('div', { class: 'actions' }, h('button', { class: 'main', onclick: () => edit(null) }, 'Add the first credential'), h('button', { onclick: add }, 'Add a file')))];
  const found = vault.entries.filter(e => (kind === 'all' || (kind === 'file') === isFile(e)) && [e.name, e.user, e.url, e.note].some(x => x?.toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name));
  if (!found.length) return [h('li', { class: 'empty' }, h('p', {}, q ? `Nothing matches “${query.trim()}”.` : 'Nothing here.'))];
  return found.map(e => h('li', {},
    h('button', { class: 'entry', onclick: () => (isFile(e) ? viewFile(e) : view(e)) }, h('span', { class: 'letter', 'aria-hidden': 'true' }, isFile(e) ? icon('file') : initial(e.name)),
      h('span', { class: 'grow' }, h('strong', {}, e.name), h('small', {}, isFile(e) ? sizeOf(e.size) : e.user || e.url || ''))),
    e.pass && iconButton('copy', `Copy password of ${e.name}`, event => copy(e.pass, event.currentTarget, true))));
}

async function copy(value, button, secret) {
  clearTimeout(clipTimer);
  try { await navigator.clipboard.writeText(value); } catch { return toast('The browser did not allow the copy.'); }
  toast(secret ? 'Password copied. It is cleared in 30 seconds.' : 'Copied.');
  if (secret) clipTimer = setTimeout(() => navigator.clipboard.writeText('').catch(() => {}), CLEAR_CLIPBOARD);
  button.replaceChildren(icon('check'));
  setTimeout(() => button.replaceChildren(icon('copy')), 1500);
}

/** only web addresses become links: a javascript: one must never run */
function webAddress(url) {
  try {
    const full = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    return ['https:', 'http:'].includes(full.protocol) ? full.href : null;
  } catch { return null; }
}

const line = (label, shown, ...buttons) => h('div', { class: 'line' }, h('div', { class: 'grow' }, h('small', {}, label), shown), ...buttons);
const text = value => h('span', { class: 'value' }, value);

const PICTURE = /^image\/(png|jpeg|gif|webp|avif|bmp)$/, PLAIN = /^(text\/|application\/(json|xml|yaml|x-yaml|toml)$)|^$/, MAX_TEXT = 200_000;

function viewFile(entry) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true }), place = h('div', { class: 'preview', hidden: true });
  const fail = e => { error.replaceChildren(e.message, ...(e.actions ?? [])); error.hidden = false; };
  let bytes = null, url = null;
  const act = (label, run, cls) => {
    const button = h('button', { type: 'button', class: cls, async onclick() {
      error.hidden = true; button.disabled = true; button.textContent = bytes ? label : 'Opening…';
      try { bytes ??= await vault.readFile(entry); if (box.open) await run(); } catch (e) { fail(e); } finally { button.disabled = false; button.textContent = label; }
    } }, label);
    return button;
  };
  const show = act('Show', () => {
    if (PICTURE.test(entry.type)) {
      url ??= URL.createObjectURL(new Blob([bytes], { type: entry.type }));
      place.replaceChildren(h('img', { src: url, alt: entry.name }));
    } else {
      let content;
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('This file cannot be shown here. Download it to open it.'); }
      place.replaceChildren(h('pre', {}, content.slice(0, MAX_TEXT), content.length > MAX_TEXT && '…'));
    }
    place.hidden = false; show.hidden = true;
  }, 'main');
  const shown = PICTURE.test(entry.type) || (PLAIN.test(entry.type) && entry.size < 1e6);
  const box = dialog(entry.name, [
    line('Size', text(sizeOf(entry.size))), line('Added', text(new Date(entry.added).toLocaleDateString(undefined, { dateStyle: 'long' }))),
    entry.note && line('Notes', text(entry.note)), place, error,
    h('div', { class: 'actions' }, shown && show,
      act('Download', () => { if (demo) throw new Error('Downloads are off in this demo.'); saveFile(bytes, entry.name, entry.type || undefined); toast('Downloaded. That copy is not encrypted.'); }, shown ? undefined : 'main'),
      h('button', { type: 'button', onclick() { box.close(); rename(entry); } }, 'Edit'),
      sure('Delete', 'Press again, it cannot be undone', async () => {
        try { await commit(options => vault.removeFile(entry, options), () => box.close(), { message: `${entry.name} deleted.` }); } catch (e) { fail(e); }
      }))].filter(Boolean));
  box.addEventListener('close', () => { if (url) URL.revokeObjectURL(url); bytes = null; });
}

function rename(entry) {
  const name = field('Name', { value: entry.name }), note = field('Notes', { value: entry.note, rows: 3 });
  const box = dialog(`Edit ${entry.name}`, form({}, [name, note], 'Save', () => {
    const next = { name: name.input.value.trim(), note: note.input.value };
    if (!next.name) throw new Error('Give it a name.');
    return save(entries => entries.map(e => (e.id === entry.id ? { ...e, ...next } : e)), {}, () => box.close());
  }, 'Saving…'), { dirty: () => name.input.value !== entry.name || note.input.value !== (entry.note ?? '') });
}

function view(entry) {
  const secret = h('span', { class: 'value' }, '••••••••••');
  let shown = false;
  const eye = iconButton('eye', 'Show password', () => {
    shown = !shown;
    secret.textContent = shown ? entry.pass : '••••••••••';
    secret.classList.toggle('mono', shown);
    eye.replaceChildren(icon(shown ? 'hide' : 'eye'));
  });
  const address = entry.url && webAddress(entry.url);
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const box = dialog(entry.name, [
    entry.user && line('User', text(entry.user), iconButton('copy', 'Copy user', e => copy(entry.user, e.currentTarget))),
    entry.pass && line('Password', secret, eye, iconButton('copy', 'Copy password', e => copy(entry.pass, e.currentTarget, true))),
    entry.url && line('Website', address ? link(address, entry.url, icon('open')) : text(entry.url)),
    entry.note && line('Notes', text(entry.note)),
    error,
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'main', onclick() { box.close(); edit(entry); } }, 'Edit'),
      sure('Delete', 'Press again to delete', async () => {
        try {
          await save(entries => entries.filter(e => e.id !== entry.id), {}, () => box.close(),
            { message: `${entry.name} deleted.`, action: { label: 'Undo', run: () => save(entries => [...entries.filter(e => e.id !== entry.id), entry]).catch(e => toast(e.message)) } });
        } catch (e) { error.replaceChildren(e.message, ...(e.actions ?? [])); error.hidden = false; }
      }))].filter(Boolean));
}

const LETTERS = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', SYMBOLS = '!#$%&*+-=?@_';
export function generate(size = 20, symbols = true) {
  const chars = symbols ? LETTERS + SYMBOLS : LETTERS;
  const limit = 256 - (256 % chars.length);
  let out = '';
  while (out.length < size)
    for (const b of crypto.getRandomValues(new Uint8Array(size))) if (b < limit && out.length < size) out += chars[b % chars.length];
  return out;
}

const save = (change, options, after, done) => commit(more => vault.save(change, { ...options, ...more }), after, done);

/** runs something that saves, asking before it writes over a newer version that does not open from here */
async function commit(run, after, done, options = {}) {
  const mine = vault;
  try { await run(options); } catch (error) {
    if (error.kind === 'newer') error.actions = [h('button', { type: 'button', class: 'danger', async onclick(e) {
      const place = e.target.parentNode;
      e.target.disabled = true;
      try { await commit(run, after, done, { force: true }); } catch (again) { place.textContent = again.message; }
    } }, 'Save over it')];
    throw error;
  }
  if (vault !== mine) return;
  lastRead = Date.now();
  await after?.();
  home();
  const late = mine.configs.filter(c => !mine.status.get(c.id)?.ok).map(nameOf);
  toast(late.length ? `${done?.message ?? 'Saved.'} ${late.join(' and ')} did not answer and will catch up on the next save.` : done?.message ?? 'Saved.', done?.action);
}

function edit(entry) {
  const name = field('Name', { value: entry?.name, autofocus: !entry, placeholder: 'Bank, mail, work…' });
  const user = field('User', { value: entry?.user, autocapitalize: 'none', spellcheck: 'false', placeholder: 'User name or email' });
  let eye;
  const pass = field('Password', { type: 'password', autocomplete: 'new-password', autocapitalize: 'none', value: entry?.pass, spellcheck: 'false', class: 'mono' }, undefined, input => (eye = reveal(input)));
  const size = h('input', { type: 'range', id: 'size', min: 12, max: 40, value: 20, 'aria-label': 'Length', oninput: () => make() });
  const symbols = h('input', { type: 'checkbox', id: 'symbols', checked: true, onchange: () => make() });
  const length = h('output', { for: 'size' }, '20');
  const options = h('div', { class: 'options', hidden: true }, h('label', { for: 'size' }, 'Length ', length), size, h('label', { class: 'check' }, symbols, 'Symbols'));
  const make = () => { length.textContent = size.value; pass.input.value = generate(+size.value, symbols.checked); eye.set(true); options.hidden = false; };
  pass.append(h('button', { type: 'button', class: 'quiet', onclick: make }, 'Generate a strong one'), options);
  const url = field('Website', { value: entry?.url, inputmode: 'url', autocapitalize: 'none', spellcheck: 'false' });
  const note = field('Notes', { value: entry?.note, rows: 3 });
  const id = entry?.id ?? crypto.randomUUID();
  const now = () => [name, user, pass, url, note].map(f => f.input.value).join('\n');
  const node = form({}, [name, user, pass, url, note], 'Save', () => {
    const next = { id, name: name.input.value.trim(), user: user.input.value.trim(), pass: pass.input.value, url: url.input.value.trim(), note: note.input.value };
    if (!next.name) { name.input.focus(); throw new Error('Give it a name.'); }
    return save(entries => [...entries.filter(e => e.id !== id), next], {}, () => box.close());
  }, 'Saving…');
  const before = now();
  const box = dialog(entry ? `Edit ${entry.name}` : 'New credential', node, { dirty: () => now() !== before });
}

// ---------------------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------------------
function settings() {
  const mine = vault;
  let changed = false;
  const repos = repositories({ configs: mine.configs, needed: mine.current?.needed, choose: true, open, changed() { changed = true; node.actions.hidden = false; } });
  const node = form({}, repos, 'Save the changes', async () => {
    const { configs, needed } = repos.state;
    const reason = problem(configs, needed);
    if (reason) throw new Error(reason);
    const keep = async () => { await store.save({ configs, stamp: mine.stamp }, passphrase); box.close(); };
    // new tokens for the same places need no new shares, and may be what lets the vault open
    const same = configs.length === mine.configs.length && configs.every(c => mine.configs.some(m => m.id === c.id));
    if (!same || (mine.current && needed !== mine.current.needed)) {
      working = true;
      const progress = (n, all) => { moving.textContent = `Moving file ${n} of ${all}. Keep the app open.`; };
      try { return await commit(options => mine.moveTo(configs, needed, { ...options, progress }), keep); } finally { working = false; moving.textContent = ''; }
    }
    mine.configs = configs;
    await keep();
    await reload();
  }, 'Saving…');
  node.actions.hidden = true;
  const moving = h('p', { class: 'tip', role: 'status' });
  node.actions.before(moving);
  const box = dialog('Settings', [h('h3', {}, 'Repositories'), node,
    h('h3', {}, 'Another device'),
    h('p', {}, 'Open the app there and choose “I already have one”. You need the passphrase, a token for each repository, and the stamp file.'),
    h('button', { type: 'button', disabled: !!demo, onclick() { saveFile(mine.stamp, 'vault.stamp'); toast('Keep it away from the repositories.'); } }, demo ? 'Download the stamp file (not in the demo)' : 'Download the stamp file'),
    ...(demo ? [] : [h('h3', {}, 'This device'), h('p', {}, 'Forgetting removes the tokens and the stamp from here. The repositories keep the vault.'),
      sure('Forget this device', 'Press again to forget', () => { store.clear(); lock(); welcome(); })])], { dirty: () => changed });
}
