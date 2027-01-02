// The list of repositories, and the sheet that connects one.
import { dialog, field, h, icon, iconButton, link, reveal } from './dom.js';
import { DEFAULT_PATH, nameOf, normalize, PROVIDERS, serverOf } from './hosts.js';
import { framesPerShare, PIECES } from './shares.js';
import { minNeeded } from './vault.js';

const USUAL = [['github', 'https://github.com'], ['gitlab', 'https://gitlab.com'], ['gitea', 'https://codeberg.org']]
  .map(([type, url]) => ({ type, url }));
const OTHER = { type: 'gitea', url: '', other: true };

/**
 * the repositories of a vault, each one connected in its own sheet
 *   choose   asks how many open the vault (not when joining one, it already knows)
 *   changed  called after every change
 */
export function repositories({ configs, needed, choose, open, changed }) {
  const state = { configs: [...configs], needed };
  const node = h('div', { class: 'repos' });
  const update = next => { state.configs = next; draw(); changed?.(state); };

  const draw = () => {
    const list = state.configs, least = minNeeded(list.length);
    if (state.needed === undefined || state.needed > list.length || state.needed < least) state.needed = least;
    const missing = USUAL.filter(u => !list.some(c => serverOf(c) === serverOf(u)));
    node.replaceChildren(
      h('ul', {},
        list.map((c, i) => h('li', {}, h('button', { type: 'button', class: 'slot', 'aria-label': `Change ${nameOf(c)}`, onclick: () => sheet(c) },
          h('span', { class: 'stamp' }, i + 1), h('span', { class: 'grow' }, h('strong', {}, nameOf(c)), h('small', {}, c.repo)), icon('next')))),
        missing.map(u => h('li', {}, h('button', { type: 'button', class: 'slot free', onclick: () => sheet(null, u) },
          h('span', { class: 'stamp off' }, icon('plus')), h('span', { class: 'grow' }, h('strong', {}, `Connect ${nameOf(u)}`), h('small', {}, 'Not connected'))))),
        h('li', {}, h('button', { type: 'button', class: 'slot free', onclick: () => sheet(null, OTHER) },
          h('span', { class: 'stamp off' }, icon('plus')), h('span', { class: 'grow' }, h('strong', {}, 'Connect another server'), h('small', {}, 'Your own GitLab, Forgejo or Gitea'))))),
      choose && list.length > 2 ? h('details', {}, h('summary', {}, `Any ${state.needed} of ${list.length} open the vault`),
        field('Providers needed to open', { value: state.needed, onchange(e) { state.needed = +e.target.value; draw(); changed?.(state); },
          options: Array.from({ length: list.length - least + 1 }, (_, i) => [least + i, `${least + i} of ${list.length}, ${framesPerShare(least + i)} of ${PIECES} frames in each`]) },
        'Always more than half, so two devices cannot save different versions.')) : '');
  };

  const sheet = (config, preset) => connect({ config, preset, open,
    done: next => update(config ? state.configs.map(c => (c === config ? next : c)) : [...state.configs, next]),
    remove: () => update(state.configs.filter(c => c !== config)) });

  draw();
  return Object.assign(node, { state });
}

function connect({ config, preset, open, done, remove }) {
  const start = config ?? preset;
  const custom = preset?.other || (config && !USUAL.some(u => serverOf(u) === serverOf(config)));
  const message = h('p', { class: 'error', role: 'alert', hidden: true });
  const type = field('Kind of server', { value: start.type, onchange: () => guide(), options: [['gitea', 'Forgejo or Gitea'], ['gitlab', 'GitLab']] });
  const url = field('Server address', { type: 'url', inputmode: 'url', value: start.url, placeholder: 'https://git.example.com', onchange: () => guide() },
    'It must allow API calls from web pages (CORS).');
  const repo = field('Repository', { value: config?.repo, placeholder: 'owner/name', autocapitalize: 'none', spellcheck: 'false' }, 'You can paste its web address.');
  const token = field('Token', { type: 'password', autocapitalize: 'none', spellcheck: 'false', placeholder: config ? 'Empty keeps the current one' : undefined },
    'Kept on this device only, encrypted with your passphrase.', input => [reveal(input),
      navigator.clipboard?.readText && iconButton('paste', 'Paste', async () => { try { input.value = (await navigator.clipboard.readText()).trim(); } catch { input.focus(); } })]);
  const path = field('File name', { value: config?.path ?? DEFAULT_PATH, autocapitalize: 'none', spellcheck: 'false' });
  const first = h('p'), second = h('p'), how = h('small');
  const kind = () => (custom ? type.input.value : start.type);
  const guide = () => {
    const p = PROVIDERS[kind()];
    let base = null;
    try { base = new URL(custom ? url.input.value : start.url).origin; } catch { /* not typed yet */ }
    first.replaceChildren(base ? link(p.newRepo(base), 'Create a private repository', icon('open')) : 'Create a private repository on your server.');
    second.replaceChildren(base ? link(p.newToken(base), 'Create a token', icon('open')) : 'Create an access token on your server.');
    how.textContent = p.token;
  };
  guide();

  const button = h('button', { class: 'main' }, config ? 'Check and save' : 'Check and connect');
  const node = h('form', { novalidate: true, async onsubmit(event) {
    event.preventDefault();
    if (button.disabled) return;
    const label = button.textContent;
    message.hidden = true; button.disabled = true; button.textContent = 'Checking…';
    try {
      const next = normalize({ id: config?.id, type: kind(), url: custom ? url.input.value || 'missing' : start.url, repo: repo.input.value,
        path: path.input.value, token: token.input.value || config?.token });
      // the same place with a new token keeps its id; another place is another host
      if (config && ['type', 'url', 'repo', 'path'].some(k => next[k] !== config[k])) next.id = crypto.randomUUID();
      await open(next).check?.();
      box.close();
      done(next);
    } catch (error) {
      message.textContent = error.kind === 'network' ? `The server is not reachable${custom ? ', or does not allow calls from web pages' : ''}.` : error.message;
      message.hidden = false;
      message.scrollIntoView({ block: 'nearest' });
    } finally { button.disabled = false; button.textContent = label; }
  } },
  custom && [type, url],
  h('ol', { class: 'how' }, h('li', {}, first, repo), h('li', {}, second, how, token)),
  h('details', {}, h('summary', {}, 'File name in the repository'), path),
  message, h('div', { class: 'actions' }, button,
    config && h('button', { type: 'button', class: 'danger', onclick() { box.close(); remove(); } }, 'Remove')));
  const before = [repo, url, path].map(f => f.input.value).join();
  const box = dialog(config ? nameOf(config) : preset.other ? 'Connect a server' : `Connect ${nameOf(start)}`, node,
    { dirty: () => !!token.input.value || [repo, url, path].map(f => f.input.value).join() !== before });
}
