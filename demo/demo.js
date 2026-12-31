// The real app over three simulated repositories, held in memory.
import { createStamp } from '../app/js/crypto.js';
import { Codec } from '../app/js/codec.js';
import { h } from '../app/js/dom.js';
import { HostError, nameOf } from '../app/js/hosts.js';
import { Vault } from '../app/js/vault.js';
import { start } from '../app/js/ui.js';
import { fromBase64 } from '../app/js/bytes.js';
import { WASM } from './wasm.js';

const PASS = 'demo passphrase';
const files = new Map(), down = new Set();
let version = 0;
const wait = () => new Promise(done => setTimeout(done, 150));
const answer = async id => { await wait(); if (down.has(id)) throw new HostError('network', 'not reachable'); };
const open = ({ id }) => ({
  async check() { await answer(id); },
  async read() { await answer(id); return files.get(id) ?? { bytes: null, version: null }; },
  async write(bytes, seen) {
    await answer(id);
    if ((files.get(id)?.version ?? null) !== seen) throw new HostError('conflict', 'changed by another device');
    files.set(id, { bytes, version: ++version });
  },
});

let device;
const store = {
  exists: true,
  async save(value, passphrase) { device = { ...value, passphrase }; },
  async load(passphrase) { return passphrase === device.passphrase ? { configs: device.configs, stamp: device.stamp } : null; },
};

const configs = [
  { id: 'gh', type: 'github', url: 'https://github.com' },
  { id: 'gl', type: 'gitlab', url: 'https://gitlab.com' },
  { id: 'cb', type: 'gitea', url: 'https://codeberg.org' },
].map(c => ({ ...c, repo: 'sample/box', path: 'vault.share', token: 'demo' }));

const entries = [
  ['Mail', 'ana@example.com', 'https://mail.example.com', 'Recovery codes are in the drawer.'],
  ['Bank', '4471 0982', 'https://bank.example.com', ''],
  ['Home router', 'admin', '192.168.1.1', ''],
  ['Cloud console', 'ana-ops', 'https://cloud.example.com', 'Second factor on the phone.'],
  ['Train tickets', 'ana@example.com', 'https://trains.example.com', ''],
].map(([name, user, url, note], i) => ({ id: `s${i}`, name, user, url, note, pass: `sample-${name.toLowerCase().replace(/\W/g, '-')}-${i}7` }));

const panel = reload => h('section', { class: 'demo' },
  h('p', {}, h('strong', {}, 'Demo with simulated repositories. '), 'Do not type real passwords. Take a provider offline and see what still opens:'),
  h('div', {}, configs.map(c => h('label', {},
    h('input', { type: 'checkbox', id: `off-${c.id}`, checked: down.has(c.id), onchange(e) {
      e.target.checked ? down.add(c.id) : down.delete(c.id);
      reload();
    } }), ` ${nameOf(c)} offline`))));

const wasm = fromBase64(WASM);
const codec = await Codec.load(wasm);
const stamp = createStamp(codec);
await store.save({ configs, stamp }, PASS);
const vault = new Vault({ codec, configs, passphrase: PASS, stamp, open });
await vault.create(2);
await vault.save(() => entries);
start({ wasm, demo: { open, store, passphrase: PASS, hint: PASS, panel } });
