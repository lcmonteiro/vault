import test from 'node:test';
import assert from 'node:assert/strict';
import { createStamp } from '../app/js/crypto.js';
import { combinations, fileBytes, framesPerShare, join, parseFile, PIECES, split } from '../app/js/shares.js';
import { Store } from '../app/js/store.js';
import { minNeeded, problem, Vault } from '../app/js/vault.js';
import { random, text } from '../app/js/bytes.js';
import { codec, config, Repos } from './helpers.js';

const stamp = createStamp(codec);
const PASS = 'correct horse battery';
const add = name => entries => [...entries, { id: name, name, user: 'u', pass: 'p4ss-' + name }];
const names = v => v.entries.map(e => e.name);

function device(repos, configs, over = {}) {
  return new Vault({ codec, configs, passphrase: PASS, stamp, open: repos.open, ...over });
}
async function fresh(ids = ['a', 'b', 'c'], needed = 2) {
  const repos = new Repos(), configs = ids.map(id => config(id));
  const vault = device(repos, configs);
  await vault.create(needed);
  return { repos, configs, vault };
}
const kind = k => error => { assert.equal(error.kind, k, error.message); return true; };

test('any needed shares join, fewer do not', () => {
  const data = random(3000);
  for (const [k, n] of [[2, 2], [2, 3], [3, 4], [3, 5], [5, 8]]) {
    const shares = split(codec, data, stamp, k, n);
    for (const group of combinations(shares, k)) assert.deepEqual(join(codec, group, stamp), data);
    for (const group of combinations(shares, k - 1)) assert.throws(() => join(codec, group, stamp), /not enough/);
  }
});

test('with two shares each has 51 of the 100 frames, none repeated, and one can be lost', () => {
  const data = random(3000), shares = split(codec, data, stamp, 2, 3);
  assert.deepEqual([PIECES, framesPerShare(2), ...shares.map(s => s.frames.length)], [100, 51, 51, 51, 51]);
  assert.equal(new Set(shares.flatMap(s => s.frames.map(f => f.join()))).size, 153);
  const short = { ...shares[0], frames: shares[0].frames.slice(1) };
  assert.deepEqual(join(codec, [short, shares[1]], stamp), data);
});

test('stamps are full size and never repeat', () => {
  assert.equal(stamp.length, 512);
  assert.notDeepEqual(createStamp(codec), stamp);
});

test('file round trip, and damaged files are refused', () => {
  const [share] = split(codec, random(50), stamp, 2, 3);
  const bytes = fileBytes([{ revision: 7, share }, { revision: 6, share }]);
  assert.deepEqual(parseFile(bytes).map(s => s.revision), [7, 6]);
  for (const bad of [new Uint8Array(), bytes.slice(0, -1), random(200)]) assert.throws(() => parseFile(bad));
});

test('opens with any 2 of 3 hosts and not with 1', async () => {
  const { repos, configs, vault } = await fresh();
  await vault.save(add('mail'));
  for (const down of ['a', 'b', 'c']) {
    repos.down = new Set([down]);
    const other = device(repos, configs);
    await other.load();
    assert.deepEqual(names(other), ['mail']);
    assert.equal(other.status.get(down).ok, false);
  }
  repos.down = new Set(['a', 'b']);
  await assert.rejects(device(repos, configs).load(), kind('hosts'));
});

test('all shares together need the passphrase and the stamp', async () => {
  const { repos, configs, vault } = await fresh();
  await vault.save(add('mail'));
  await assert.rejects(device(repos, configs, { passphrase: 'wrong wrong wrong' }).load(), kind('key'));
  await assert.rejects(device(repos, configs, { stamp: createStamp(codec) }).load(), kind('key'));
  // even decoded, the content is ciphertext
  const joined = join(codec, ['a', 'b'].map(id => parseFile(repos.files.get(id).bytes)[0].share), stamp);
  assert.ok(!Buffer.from(joined).includes('mail') && !Buffer.from(joined).includes('p4ss'));
});

test('a damaged share does not stop the others', async () => {
  const { repos, configs, vault } = await fresh();
  await vault.save(add('mail'));
  repos.files.get('a').bytes[60] ^= 0xff;
  const other = device(repos, configs);
  await other.load();
  assert.deepEqual(names(other), ['mail']);
});

test('an interrupted save keeps the previous version', async () => {
  for (const [ids, k] of [[['a', 'b'], 2], [['a', 'b', 'c'], 2]]) {
    const { repos, configs, vault } = await fresh(ids, k);
    await vault.save(add('one'));
    repos.readOnly = new Set(ids.slice(1)); // only the first host takes the new share
    await assert.rejects(vault.save(add('two')), kind('hosts'));
    await assert.rejects(vault.save(add('two')), kind('hosts')); // and again
    repos.readOnly.clear();
    const other = device(repos, configs);
    await other.load();
    assert.deepEqual(names(other), ['one']);
    assert.equal(other.newer, true);
    await assert.rejects(other.save(add('three')), kind('newer'));
    await vault.save(add('two')); // the device that was interrupted just goes on
    await other.save(add('three'));
    assert.deepEqual(names(other), ['one', 'two', 'three']);
  }
});

test('a save with one host down catches up later', async () => {
  const { repos, configs, vault } = await fresh();
  repos.down.add('c');
  await vault.save(add('one'));
  assert.equal(vault.status.get('c').ok, false);
  repos.down = new Set(['a']); // b is new, c is old: nothing complete is newer than the base
  const other = device(repos, configs);
  await other.load();
  assert.equal(other.newer, true); // it knows it is looking at an old version
  repos.down.clear();
  await other.save(add('two'));
  assert.deepEqual(names(other), ['one', 'two']);
  assert.ok([...other.status.values()].every(s => s.ok));
});

test('two devices saving at once keep both entries', async () => {
  const { repos, configs, vault } = await fresh();
  const other = device(repos, configs);
  await other.load();
  repos.before = () => new Promise(done => setTimeout(done, Math.random() * 5));
  await Promise.all([vault.save(add('mine')), other.save(add('theirs'))]);
  const third = device(repos, configs);
  await third.load();
  assert.deepEqual(names(third).sort(), ['mine', 'theirs']);
});

test('never creates over a vault, or when a host does not answer', async () => {
  const { repos, configs } = await fresh();
  await assert.rejects(device(repos, configs).create(2), kind('exists'));
  await assert.rejects(device(repos, configs, { stamp: createStamp(codec) }).create(2), kind('exists'));
  const empty = new Repos();
  empty.down.add('a');
  await assert.rejects(device(empty, configs).create(2), kind('hosts'));
  await assert.rejects(device(new Repos(), configs).load(), kind('empty'));
});

test('hosts can be replaced and added', async () => {
  const { repos, configs, vault } = await fresh();
  await vault.save(add('mail'));
  const next = [configs[0], configs[1], config('d'), config('e')];
  await vault.save(e => e, { configs: next, needed: 3 });
  // a device with the old list notices, and does not write over it
  const old = device(repos, configs);
  await assert.rejects(old.load().then(() => old.save(add('x'))), e => ['newer', 'hosts'].includes(e.kind));
  const other = device(repos, next);
  await other.load();
  assert.deepEqual(names(other), ['mail']);
  // a failed change keeps the old list
  repos.down = new Set(['f', 'b']);
  await assert.rejects(vault.save(e => e, { configs: [configs[0], configs[1], config('f')], needed: 2 }), kind('hosts'));
  assert.equal(vault.configs, next);
  repos.down.clear();
  await vault.load();
  assert.deepEqual(names(vault), ['mail']);
});

test('a new host holding another vault is not written over', async () => {
  const { repos, vault, configs } = await fresh();
  const foreign = [config('x'), config('y')];
  await device(repos, foreign, { stamp: createStamp(codec) }).create(2);
  await assert.rejects(vault.save(e => e, { configs: [...configs, foreign[0]], needed: 3 }), kind('exists'));
});

test('no provider may hold enough shares', () => {
  assert.equal(problem([config('a'), config('b')], 2), null);
  assert.match(problem([config('a')], 2), /at least two/);
  assert.match(problem([config('a', 'same.example'), config('b', 'SAME.example')], 2), /another provider/);
  assert.equal(problem([config('a', 'same.example'), config('b'), config('c', 'same.example'), config('d')], 3), null);
  assert.match(problem([config('a'), config('a')], 2), /twice/);
  assert.deepEqual([2, 3, 4, 5].map(minNeeded), [2, 2, 3, 3]);
});

test('the device store opens only with its passphrase', async () => {
  const map = new Map();
  const store = new Store({ getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) });
  await store.save({ configs: [config('a')], stamp }, PASS);
  assert.ok(!text(Uint8Array.from([...map.values()][0], c => c.charCodeAt(0))).includes('a.example'));
  assert.equal(await store.load('nope'), null);
  assert.deepEqual((await store.load(PASS)).stamp, stamp);
});
