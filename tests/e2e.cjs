// The installed app in a browser, against fakes of the three provider APIs.
//   node tests/e2e.cjs [screenshots folder]        (needs playwright)
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const APP = path.join(__dirname, '../app'), shots = process.argv[2];
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', wasm: 'application/wasm', webmanifest: 'application/manifest+json' };
const PASS = 'a long passphrase';

const repos = { 'api.github.com': {}, 'gitlab.com': {}, 'codeberg.org': {} }, down = new Set(), log = [];
let version = 0;
async function provider(route) {
  const request = route.request(), url = new URL(request.url()), method = request.method();
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, private-token, content-type', 'access-control-allow-methods': '*' };
  const reply = (status, body) => route.fulfill({ status, headers, json: body });
  if (method === 'OPTIONS') return reply(200, {});
  log.push(`${method} ${url.host}`);
  if (down.has(url.host)) return route.abort();
  const repo = repos[url.host], sent = request.headers();
  if (!(sent.authorization ?? sent['private-token'])?.includes('token-')) return reply(401, {});
  if (!/contents|files/.test(url.pathname)) return reply(200, { private: true, visibility: 'private', default_branch: 'main', permissions: { push: true } });
  if (method === 'GET') return repo.file ? reply(200, { content: repo.file, encoding: 'base64', sha: repo.version, last_commit_id: repo.version }) : reply(404, {});
  const body = request.postDataJSON();
  if ((body.sha ?? body.last_commit_id) !== repo.version) return reply(409, {});
  Object.assign(repo, { file: body.content, version: `v${++version}` });
  return reply(200, {});
}

(async () => {
  const server = createServer(async (req, res) => {
    const file = path.join(APP, req.url.split('?')[0].replace(/\/$/, '/index.html'));
    try { const data = await readFile(file); res.setHeader('content-type', TYPES[path.extname(file).slice(1)]); res.end(data); }
    catch { res.statusCode = 404; res.end(); }
  }).listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  const origin = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  const errors = [];
  const device = async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
    await context.route(url => url.host in repos, provider);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => m.type() === 'error' && !/ERR_FAILED|404|401/.test(m.text()) && errors.push(m.text()));
    await page.goto(origin);
    return page;
  };
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
  const button = (page, name, exact = true) => page.getByRole('button', { name, exact });
  const press = (page, name, exact) => button(page, name, exact).click();
  const fill = (page, label, value) => page.getByLabel(label, { exact: true }).fill(value);
  const connect = async (page, name, repo, token = 'token-1') => {
    await press(page, `Connect ${name}`, false);
    await fill(page, 'Repository', repo);
    await fill(page, 'Token', token);
    await press(page, 'Check and connect');
  };
  const connectAll = async page => {
    for (const [name, repo] of [['GitHub', 'https://github.com/me/one'], ['GitLab', 'me/two'], ['Codeberg', 'me/three']]) {
      await connect(page, name, repo);
      await button(page, `Change ${name}`).waitFor();
    }
  };
  const unlock = async (page, pass) => { await fill(page, 'Passphrase', pass); await press(page, 'Unlock'); };

  // create: the passphrase
  const page = await device();
  await shot(page, '1-welcome');
  await press(page, 'Create a vault');
  await fill(page, 'Passphrase', 'short');
  await press(page, 'Continue');
  await page.getByText('Use at least 12').waitFor();
  await fill(page, 'Passphrase', PASS);
  await fill(page, 'Repeat it', PASS);
  await shot(page, '2-passphrase');
  await press(page, 'Continue');

  // the repositories: links with everything filled in, a refused token, then the three
  await press(page, 'Connect GitHub', false);
  assert.match(await page.getByRole('link', { name: 'Create a token' }).getAttribute('href'), /^https:\/\/github\.com\/settings\/personal-access-tokens\/new\?.*contents=write/);
  await shot(page, '3-connect');
  await fill(page, 'Repository', 'me/one');
  await fill(page, 'Token', 'bad');
  await press(page, 'Check and connect');
  await page.getByText('token refused').waitFor();
  await press(page, 'Close');
  await page.getByText('Discard your changes?').waitFor();
  await press(page, 'Discard');
  await connectAll(page);
  await shot(page, '4-repositories');

  // the phone closes the app half way: it goes on from there
  await page.reload();
  await unlock(page, PASS);
  await button(page, 'Change Codeberg').waitFor();
  await press(page, 'Continue');
  await press(page, 'Create the vault');
  await page.getByText('Download the stamp file first').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), press(page, 'Download the stamp file', false)]);
  const stamp = await download.path();
  assert.equal((await readFile(stamp)).length, 512);
  await shot(page, '5-stamp');
  await press(page, 'Create the vault');
  await page.getByText('Your vault is ready').waitFor();
  await shot(page, '6-empty');

  // add, copy
  await press(page, 'Add the first credential');
  await fill(page, 'Name', 'Mail <b>');
  await fill(page, 'User', 'me@example.com');
  await press(page, 'Generate a strong one');
  await fill(page, 'Website', 'javascript:alert(1)');
  const secret = await page.getByLabel('Password', { exact: true }).inputValue();
  assert.equal(secret.length, 20);
  await shot(page, '7-edit');
  await press(page, 'Save');
  await page.getByText('Saved.').waitFor();
  await press(page, 'Copy password of Mail <b>');
  await page.getByText('Password copied').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), secret);
  for (const repo of Object.values(repos)) assert.ok(!Buffer.from(repo.file, 'base64').includes(secret));
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('token-'));

  // a second device, with one provider down
  const other = await device();
  await press(other, 'I already have one');
  await fill(other, 'Passphrase', PASS);
  await press(other, 'Continue');
  await connectAll(other);
  await press(other, 'Continue');
  down.add('gitlab.com');
  await other.locator('#stamp-file').setInputFiles(stamp);
  await other.getByText('Stamp loaded.').waitFor();
  await press(other, 'Open the vault');
  await button(other, 'Mail <b> me@example.com', false).click();
  await shot(other, '8-view');
  assert.equal(await other.getByRole('link').count(), 0); // a javascript: address is only text
  await press(other, 'Edit');
  await fill(other, 'User', 'new@example.com');
  await press(other, 'Save');
  await other.getByText('GitLab did not answer and will catch up').waitFor();
  await shot(other, '9-one-down');

  // lock, wrong passphrase, unlock reads the change
  await press(page, 'Lock');
  await unlock(page, 'wrong');
  await page.getByText('Wrong passphrase.').waitFor();
  await unlock(page, PASS);
  await page.getByText('new@example.com').waitFor();

  // too many down: nothing opens, then it comes back
  down.add('codeberg.org');
  await press(page, 'Reload');
  await page.getByText('Not enough shares to open').waitFor();
  assert.equal(await page.getByText('new@example.com').count(), 0);
  await shot(page, '10-closed');
  down.clear();
  await press(page, 'Try again');
  await page.getByText('new@example.com').waitFor();

  // fewer repositories, from the settings
  await press(page, 'Settings');
  await shot(page, '11-settings');
  await press(page, 'Change Codeberg');
  await press(page, 'Remove');
  await press(page, 'Save the changes');
  await page.getByText('Saved.').waitFor();
  assert.equal(await page.locator('.envelope').count(), 2);
  await press(other, 'Reload');
  await other.getByText('new@example.com').waitFor();

  // delete, and undo
  const entry = button(page, 'Mail <b> new@example.com', false);
  await entry.click();
  await press(page, 'Delete');
  await press(page, 'Press again to delete');
  await page.getByText('Your vault is ready').waitFor();
  await press(page, 'Undo');
  await entry.waitFor();

  // nothing wider than a small phone
  await page.setViewportSize({ width: 340, height: 700 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 340);

  // installable: manifest without problems, and the app opens without network
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(installabilityErrors.filter(e => e.errorId !== 'in-incognito'), []);
  await page.evaluate(() => navigator.serviceWorker.ready);
  server.closeAllConnections(); await new Promise(done => server.close(done));
  await page.reload();
  await button(page, 'Unlock').waitFor();

  assert.deepEqual(errors, []);
  await browser.close();
  console.log(`ok, ${log.length} provider calls`);
})().catch(error => { console.error(error); process.exit(1); });
