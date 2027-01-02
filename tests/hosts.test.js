import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, openHost } from '../app/js/hosts.js';
import { toBase64 } from '../app/js/bytes.js';

const BYTES = new Uint8Array([1, 2, 250]);
const kind = k => e => { assert.equal(e.kind, k, e.message); return true; };

/** a host whose server answers `routes`: 'METHOD url' -> [status, body] */
function host(type, routes, repo = 'me/box') {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    const [status, body] = routes[`${init.method} ${url}`] ?? [404, { message: 'Not Found' }];
    return new Response(JSON.stringify(body), { status });
  };
  return { host: openHost(normalize({ type, repo, token: 'secret' }), fetch), calls };
}

const API = {
  github: ['https://api.github.com/repos/me/box', '/contents/vault.share', ''],
  gitea: ['https://codeberg.org/api/v1/repos/me/box', '/contents/vault.share', ''],
  gitlab: ['https://gitlab.com/api/v4/projects/me%2Fbox', '/repository/files/vault.share', '?ref=HEAD'],
};

for (const [type, [repo, file, ref]] of Object.entries(API)) {
  test(`${type}: reads, and tells no file from no access`, async () => {
    const found = { content: toBase64(BYTES), encoding: 'base64', sha: 'v1', last_commit_id: 'v1' };
    const a = host(type, { [`GET ${repo}${file}${ref}`]: [200, found] });
    assert.deepEqual(await a.host.read(), { bytes: BYTES, version: 'v1' });
    assert.equal(a.calls[0].cache, 'no-store');
    assert.ok(!a.calls[0].url.includes('secret'));
    const b = host(type, { [`GET ${repo}`]: [200, {}] });
    assert.deepEqual(await b.host.read(), { bytes: null, version: null });
    await assert.rejects(host(type, {}).host.read(), kind('auth'));
  });

  test(`${type}: creates, updates and reports conflicts`, async () => {
    const create = type === 'github' ? 'PUT' : 'POST';
    const a = host(type, { [`GET ${repo}`]: [200, { default_branch: 'trunk' }], [`${create} ${repo}${file}`]: [201, {}], [`PUT ${repo}${file}`]: [200, {}] });
    await a.host.write(BYTES, null);
    await a.host.write(BYTES, 'v1');
    const last = a.calls.at(-1).body;
    assert.equal(last.content, toBase64(BYTES));
    assert.equal(type === 'gitlab' ? last.last_commit_id : last.sha, 'v1');
    if (type === 'gitlab') assert.equal(last.branch, 'trunk');
    const status = type === 'gitlab' ? [400, { message: 'You are attempting to update a file that has changed since you started editing it.' }] : [409, {}];
    const b = host(type, { [`GET ${repo}`]: [200, {}], [`PUT ${repo}${file}`]: status });
    await assert.rejects(b.host.write(BYTES, 'v0'), kind('conflict'));
  });

  test(`${type}: downloads and removes`, async () => {
    const raw = { github: `${repo}${file}`, gitea: `${repo}/raw/vault.share`, gitlab: `${repo}${file}/raw?ref=HEAD` }[type];
    const a = host(type, { [`GET ${raw}`]: [200, 'bytes'], [`GET ${repo}`]: [200, { default_branch: 'trunk' }] });
    assert.equal(new TextDecoder().decode(await a.host.download()), '"bytes"');
    await a.host.remove(); // not there: nothing to do
    const b = host(type, { [`GET ${repo}${file}${ref}`]: [200, { sha: 'v1' }], [`GET ${repo}`]: [200, { default_branch: 'trunk' }], [`DELETE ${repo}${file}`]: [200, {}] });
    await b.host.remove();
    const last = b.calls.at(-1);
    assert.equal(last.method, 'DELETE');
    assert.equal(type === 'gitlab' ? last.body.branch : last.body.sha, type === 'gitlab' ? 'trunk' : 'v1');
  });

  test(`${type}: refuses public repositories`, async () => {
    const pub = host(type, { [`GET ${repo}`]: [200, { private: false, visibility: 'public' }] });
    await assert.rejects(pub.host.check(), kind('public'));
    const priv = host(type, { [`GET ${repo}`]: [200, { private: true, visibility: 'private' }] });
    await priv.host.check();
  });
}

test('configs are cleaned and checked', () => {
  const ok = normalize({ type: 'github', repo: 'https://github.com/me/box.git', token: ' t ' });
  assert.deepEqual([ok.repo, ok.path, ok.token], ['me/box', 'vault.share', 't']);
  assert.equal(normalize({ type: 'gitlab', repo: 'group/sub/box', token: 't' }).repo, 'group/sub/box');
  for (const bad of [{ repo: 'box' }, { repo: 'me/../x' }, { repo: 'me/box', token: '' }, { type: 'gitea', url: 'http://x.y', repo: 'me/box' }, { repo: 'me/box', path: '../x' }])
    assert.throws(() => normalize({ type: 'github', token: 't', ...bad }), kind('config'));
});
