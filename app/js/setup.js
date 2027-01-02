// Creating a vault, or opening it on another device, in three steps. The passphrase comes
// first: with it, what was done so far is kept encrypted, and survives a visit to a provider
// for a token even if the phone closes the app meanwhile.
import { createStamp } from './crypto.js';
import { field, form, h, icon, reveal, saveFile } from './dom.js';
import { repositories } from './connect.js';
import { problem, Vault } from './vault.js';

const MIN_PASSPHRASE = 12;

/** app: { codec, open, store, show, cancel, finish(vault, passphrase) }; draft: a setup to go on with */
export function setup(app, fresh, draft, passphrase = '') {
  const { codec, store } = app;
  const state = { configs: draft?.configs ?? [], needed: draft?.setup.needed, stamp: draft?.stamp ?? (fresh ? createStamp(codec) : null), saved: draft?.setup.saved ?? false };
  const keep = () => store.save({ configs: state.configs, stamp: state.stamp, setup: { fresh, needed: state.needed, saved: state.saved } }, passphrase);

  const page = (step, title, intro, body, back) => app.show(h('main', { class: 'page' },
    h('div', { class: 'progress', role: 'img', 'aria-label': `Step ${step} of 3` }, [1, 2, 3].map(i => h('i', { class: i <= step ? 'on' : '' }))),
    h('h1', {}, title), h('p', {}, intro), body,
    h('button', { type: 'button', class: 'quiet back', onclick: back }, 'Back')));

  function askPassphrase() {
    const first = field('Passphrase', { type: 'password', autocomplete: fresh ? 'new-password' : 'current-password', value: passphrase, autofocus: true },
      fresh ? ' ' : undefined, reveal);
    const again = fresh && field('Repeat it', { type: 'password', autocomplete: 'new-password', value: passphrase });
    const count = () => {
      const size = first.input.value.length;
      first.hint.textContent = size >= MIN_PASSPHRASE ? 'Long enough. Longer is still better.' : `${size} of at least ${MIN_PASSPHRASE} characters`;
      first.hint.classList.toggle('good', size >= MIN_PASSPHRASE);
    };
    if (fresh) { first.input.addEventListener('input', count); count(); }
    page(1, fresh ? 'Choose a passphrase' : 'Your passphrase',
      fresh ? 'Four or more unrelated words are strong and easy to type. Nobody can recover it, and it cannot be changed later.' : 'The one you chose when you created the vault.',
      form({}, [first, again], 'Continue', async () => {
        const typed = first.input.value;
        if (!typed) throw new Error('Type the passphrase.');
        if (fresh && typed.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
        if (fresh && typed !== again.input.value) throw new Error('The two are different.');
        passphrase = typed;
        await keep();
        connectAll();
      }), () => { store.clear(); app.cancel(); });
  }

  function connectAll() {
    const repos = repositories({ configs: state.configs, needed: state.needed, choose: fresh, open: app.open, async changed(s) {
      state.configs = s.configs; state.needed = s.needed;
      note();
      await keep();
    } });
    const tip = h('p', { class: 'tip', role: 'status' });
    const note = () => {
      const n = state.configs.length;
      tip.textContent = !fresh ? (n ? `${n} connected. Add every one this vault uses.` : '')
        : n < 2 ? `${n} connected. You need at least two.` : n === 2 ? 'With two, both are always needed, and losing one loses the vault. A third protects from that.' : 'Ready. You can lose one and still open the vault.';
    };
    note();
    page(2, 'Connect your repositories', fresh ? 'Each provider keeps only a part, never enough to rebuild the vault. Three is a good number.' : 'The same ones as on your other device.',
      form({}, [repos, tip], 'Continue', () => {
        const reason = problem(state.configs, fresh ? state.needed : state.configs.length);
        if (reason) throw new Error(reason);
        state.needed = repos.state.needed;
        askStamp();
      }), askPassphrase);
  }

  function askStamp() {
    const status = h('p', { class: 'tip', role: 'status' });
    const say = () => { status.textContent = fresh ? (state.saved ? 'Downloaded. Now move a copy somewhere safe.' : '') : state.stamp ? 'Stamp loaded.' : ''; };
    say();
    const input = h('input', { type: 'file', id: 'stamp-file', class: 'hidden', async onchange() {
      const bytes = new Uint8Array(await input.files[0]?.arrayBuffer() ?? 0);
      state.stamp = bytes.length === codec.stampSize ? bytes : null;
      say();
      if (!state.stamp) status.textContent = 'That is not a stamp file.'; else await keep();
    } });
    const pick = fresh
      ? h('button', { type: 'button', class: 'slot', async onclick() { saveFile(state.stamp, 'vault.stamp'); state.saved = true; say(); await keep(); } },
        h('span', { class: 'stamp' }, icon('file')), h('span', { class: 'grow' }, h('strong', {}, 'Download the stamp file'), h('small', {}, 'vault.stamp, 512 bytes')))
      : h('label', { class: 'slot', for: 'stamp-file' }, h('span', { class: 'stamp' }, icon('file')),
        h('span', { class: 'grow' }, h('strong', {}, 'Choose the stamp file'), h('small', {}, 'vault.stamp')), input);
    page(3, fresh ? 'Save your stamp' : 'Your stamp',
      fresh ? 'Every device needs this file, together with the passphrase. If you lose it and your devices, the vault is gone. Keep a copy on a USB drive or in another cloud, not in these repositories.'
        : 'The file you downloaded when you created the vault.',
      form({}, [pick, status], fresh ? 'Create the vault' : 'Open the vault', async () => {
        if (!state.stamp) throw new Error('Choose the stamp file.');
        if (fresh && !state.saved) throw new Error('Download the stamp file first. It is the only copy outside this device.');
        const vault = new Vault({ codec, configs: state.configs, passphrase, stamp: state.stamp, open: app.open });
        if (fresh) await vault.create(state.needed);
        await vault.load();
        if (vault.current.total !== state.configs.length)
          throw new Error(`This vault uses ${vault.current.total} repositories and you connected ${state.configs.length}. Go back and add the others.`);
        await store.save({ configs: state.configs, stamp: state.stamp }, passphrase);
        navigator.storage?.persist?.().catch(() => {});
        app.finish(vault, passphrase);
      }, fresh ? 'Creating…' : 'Opening…'), connectAll);
  }

  if (!draft) askPassphrase();
  else if (state.saved) askStamp();
  else connectAll();
}
