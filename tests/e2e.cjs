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
    const context = await browser.newContext({ viewport: { width: 420, height: 860 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
    await context.route(url => url.host in repos, provider);
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => m.type() === 'error' && !/ERR_FAILED|404|401/.test(m.text()) && errors.push(m.text()));
    await page.goto(origin);
    return page;
  };
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
  const add = async (page, type, repo) => {
    if (!await page.getByLabel('Provider').isVisible()) await page.getByRole('button', { name: 'Add a repository' }).click();
    await page.getByLabel('Provider').selectOption(type);
    await page.getByLabel('Repository', { exact: true }).fill(repo);
    await page.getByLabel('Access token').fill(`token-${type}`);
    await page.getByRole('button', { name: 'Check and add' }).click();
    await page.getByRole('button', { name: `Remove ${repo}` }).waitFor();
  };
  const addAll = async page => { await add(page, 'github', 'me/one'); await add(page, 'gitlab', 'me/two'); await add(page, 'gitea', 'me/three'); };

  // create
  const page = await device();
  await shot(page, 'welcome');
  await page.getByRole('button', { name: 'Create a vault' }).click();
  await addAll(page);
  await page.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await page.getByLabel('Passphrase again').fill(PASS);
  await page.getByRole('button', { name: 'Create the vault' }).click();
  await page.getByText('Download the stamp file first').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download the stamp file' }).click()]);
  const stamp = await download.path();
  assert.equal((await readFile(stamp)).length, 512);
  await shot(page, 'setup');
  await page.getByRole('button', { name: 'Create the vault' }).click();
  await page.getByText('Any 2 of these 3').waitFor();

  // add, copy
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByLabel('Name').fill('Mail <b>');
  await page.getByLabel('User', { exact: true }).fill('me@example.com');
  await page.getByRole('button', { name: 'Generate' }).click();
  const secret = await page.getByLabel('Password', { exact: true }).inputValue();
  assert.equal(secret.length, 20);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved to every repository.').waitFor();
  await page.getByRole('button', { name: 'Copy password of Mail' }).click();
  await page.getByText('Password copied').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), secret);
  for (const repo of Object.values(repos)) assert.ok(!Buffer.from(repo.file, 'base64').includes(secret));
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('token-'));

  // a second device, with one provider down
  const other = await device();
  await other.getByRole('button', { name: 'Open my vault' }).click();
  await addAll(other);
  down.add('gitlab.com');
  await other.locator('#stamp-file').setInputFiles(stamp);
  await other.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await other.getByRole('button', { name: 'Open the vault' }).click();
  await other.getByRole('button', { name: 'Mail <b>', exact: false }).first().waitFor();
  await other.getByRole('button', { name: 'Mail <b> me@example.com' }).click();
  await other.getByLabel('User', { exact: true }).fill('new@example.com');
  await other.getByRole('button', { name: 'Save' }).click();
  await other.getByText('1 repository did not take it').waitFor();
  await shot(other, 'one-down');

  // lock, wrong passphrase, unlock reads the change
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.getByLabel('Passphrase', { exact: true }).fill('wrong');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('Wrong passphrase.').waitFor();
  await page.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByText('new@example.com').waitFor();

  // too many down: nothing opens, then it comes back
  down.add('codeberg.org');
  await page.getByRole('button', { name: 'Reload' }).click();
  await page.getByText('Not enough shares to open').waitFor();
  assert.equal(await page.getByText('new@example.com').count(), 0);
  down.clear();
  await page.getByRole('button', { name: 'Reload' }).click();
  await page.getByText('new@example.com').waitFor();

  // fewer repositories, from the settings
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Remove me/three' }).click();
  await page.getByRole('button', { name: 'Save repositories' }).click();
  await page.getByText('Any 2 of these 2').waitFor();
  await other.getByRole('button', { name: 'Reload' }).click();
  await other.getByText('new@example.com').waitFor();

  // delete
  await page.getByRole('button', { name: 'Mail <b> new@example.com' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Press again to delete' }).click();
  await page.getByText('No credentials yet').waitFor();

  // installable: manifest without problems, and the app opens without network
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(installabilityErrors.filter(e => e.errorId !== 'in-incognito'), []);
  await page.evaluate(() => navigator.serviceWorker.ready);
  server.closeAllConnections(); await new Promise(done => server.close(done));
  await page.reload();
  await page.getByRole('button', { name: 'Unlock' }).waitFor();

  assert.deepEqual(errors, []);
  await browser.close();
  console.log(`ok, ${log.length} provider calls`);
})().catch(error => { console.error(error); process.exit(1); });
