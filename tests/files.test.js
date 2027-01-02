import test from 'node:test';
import assert from 'node:assert/strict';
import { createStamp } from '../app/js/crypto.js';
import { MAX_FILE, padded } from '../app/js/files.js';
import { Vault } from '../app/js/vault.js';
import { random, utf8 } from '../app/js/bytes.js';
import { codec, config, Repos } from './helpers.js';

const stamp = createStamp(codec);
const device = (repos, configs) => new Vault({ codec, configs, passphrase: 'correct horse battery', stamp, open: repos.open });
const big = size => { const b = new Uint8Array(size); for (let i = 0; i < size; i += 65536) b.set(random(Math.min(65536, size - i)), i); return b; };
const file = (name, bytes) => ({ name, type: 'application/pdf', bytes });
const blobs = repos => [...repos.files.keys()].filter(k => k.includes('.files/'));
async function fresh(ids = ['a', 'b', 'c']) {
  const repos = new Repos(), configs = ids.map(id => config(id)), vault = device(repos, configs);
  await vault.create(2);
  await vault.load();
  return { repos, configs, vault };
}

test('files open from any two hosts, on another device too', async () => {
  const { repos, configs, vault } = await fresh();
  const bytes = big(700_000), text = utf8('secret contract '.repeat(20));
  await vault.addFiles([file('scan.pdf', bytes), file('empty', new Uint8Array()), file('note', text)]);
  assert.equal(blobs(repos).length, 9);
  for (const { bytes: b } of repos.files.values()) assert.ok(!Buffer.from(b).includes('secret contract') && !Buffer.from(b).includes('scan.pdf'));
  const other = device(repos, configs);
  await other.load();
  assert.deepEqual(other.entries.map(e => [e.kind, e.name, e.size]), [['file', 'scan.pdf', 700_000], ['file', 'empty', 0], ['file', 'note', 320]]);
  for (const down of ['a', 'b', 'c']) {
    repos.down = new Set([down]);
    assert.deepEqual(await other.readFile(other.entries[0]), bytes);
  }
  repos.down = new Set();
  assert.deepEqual((await other.readFile(other.entries[1])).length, 0);
  repos.downloads = [];
  assert.deepEqual(await other.readFile(other.entries[2]), text);
  assert.equal(repos.downloads.length, 2); // no more than needed
  repos.down = new Set(['a', 'b']);
  await assert.rejects(other.readFile(other.entries[0]), /does not open/);
});

test('a damaged or swapped share is noticed', async () => {
  const { repos, vault } = await fresh();
  const bytes = big(5000);
  await vault.addFiles([file('x', bytes)]);
  const key = blobs(repos)[0];
  repos.files.get(key).bytes = repos.files.get(key).bytes.map((b, i) => (i > 60 ? b ^ 1 : b));
  assert.deepEqual(await vault.readFile(vault.entries[0]), bytes);
});

test('a file that not every host takes leaves nothing behind', async () => {
  const { repos, vault } = await fresh();
  repos.readOnly = new Set(['c']);
  await assert.rejects(vault.addFiles([file('x', big(100))]), /Every provider/);
  assert.deepEqual([blobs(repos).length, vault.entries.length], [0, 0]);
  await assert.rejects(vault.addFiles([file('x', new Uint8Array(MAX_FILE + 1))]), /10 MB/);
});

test('removing a file removes its shares', async () => {
  const { repos, vault } = await fresh();
  await vault.addFiles([file('x', big(100)), file('y', big(100))]);
  await vault.removeFile(vault.entries[0]);
  assert.deepEqual([blobs(repos).length, vault.entries.map(e => e.name)], [3, ['y']]);
});

test('files follow the vault to other hosts', async () => {
  const { repos, configs, vault } = await fresh();
  const bytes = big(3000);
  await vault.addFiles([file('x', bytes)]);
  const entry = vault.entries[0];
  // it fails: everything stays as it was
  repos.readOnly = new Set(['e']);
  await assert.rejects(vault.moveTo([configs[0], config('d'), config('e')], 2), /Every provider/);
  assert.equal(blobs(repos).length, 3);
  assert.deepEqual(await vault.readFile(vault.entries[0]), bytes);
  // it works: two of the three are new, so the old shares would not be enough
  repos.readOnly.clear();
  await vault.moveTo([configs[0], config('d'), config('e')], 2);
  assert.deepEqual(blobs(repos).map(k => k[0]).sort(), ['a', 'd', 'e']);
  assert.notEqual(vault.entries[0].blob, entry.blob);
  repos.down = new Set(['a', 'b', 'c']);
  const other = device(repos, vault.configs);
  await other.load();
  assert.deepEqual(await other.readFile(other.entries[0]), bytes);
});

test('sizes are rounded, by little', () => {
  assert.deepEqual([padded(1), padded(1024), padded(1025)], [1024, 1024, 2048]);
  for (const n of [20_000, 333_333, 5_000_001]) assert.ok(padded(n) >= n && padded(n) < n * 1.07);
});

test('the largest file is quick enough', async () => {
  const { vault } = await fresh();
  const bytes = big(MAX_FILE), start = performance.now();
  await vault.addFiles([file('x', bytes)]);
  const wrote = performance.now();
  assert.deepEqual((await vault.readFile(vault.entries[0])).length, bytes.length);
  console.log(`10 MB: write ${Math.round(wrote - start)} ms, read ${Math.round(performance.now() - wrote)} ms`);
});
