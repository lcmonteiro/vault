// Where the shares live: one file in a private repository of each provider.
//   read()                 -> { bytes | null, version }
//   write(bytes, version)  fails with kind 'conflict' when the file changed since `version`
//   download()             -> bytes, also of a large file
//   remove()               deletes the file, if it is there
//   check()                -> fails unless the repository is private and writable
import { fromBase64, toBase64 } from './bytes.js';

export class HostError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

export const PROVIDERS = {
  github: { label: 'GitHub', url: 'https://github.com', fixed: true,
    newRepo: url => `${url}/new?name=vault-share&visibility=private`,
    newToken: url => `${url}/settings/personal-access-tokens/new?name=Split+Vault&contents=write`,
    token: 'Choose a long expiration. Under Repository access, pick Only select repositories and then yours. The Contents permission is already set to read and write.' },
  gitlab: { label: 'GitLab', url: 'https://gitlab.com',
    newRepo: url => `${url}/projects/new#blank_project`,
    newToken: url => `${url}/-/user_settings/personal_access_tokens?name=Split+Vault&scopes=api`,
    token: 'The api scope is already chosen. Choose a long expiration. This token reaches all your projects there.' },
  gitea: { label: 'Forgejo or Gitea', url: 'https://codeberg.org',
    newRepo: url => `${url}/repo/create`,
    newToken: url => `${url}/user/settings/applications`,
    token: 'Give it a name, and under permissions set repository to read and write.' },
};

export const DEFAULT_PATH = 'vault.share';
const MESSAGE = 'Update', LONG = 180_000;
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

/** the server that sees the share: shares on the same one count together */
export const serverOf = config => new URL(config.url).host.toLowerCase();

const NAMES = { 'github.com': 'GitHub', 'gitlab.com': 'GitLab', 'codeberg.org': 'Codeberg' };
export const nameOf = config => NAMES[serverOf(config)] ?? serverOf(config);

/** a clean config from what was typed, or an error to show */
export function normalize({ id, type, url, repo, path, token }) {
  const provider = PROVIDERS[type];
  if (!provider) throw new HostError('config', 'Choose a provider.');
  let base;
  try { base = new URL(provider.fixed ? provider.url : (url || provider.url).trim()); } catch { /* below */ }
  if (base?.protocol !== 'https:') throw new HostError('config', 'The server address must start with https://.');
  repo = (repo ?? '').trim().replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '').replace(/^\/+|\/+$/g, '');
  const parts = repo.split('/');
  if (parts.length < 2 || (type !== 'gitlab' && parts.length > 2) || parts.some(p => !p || p === '.' || p === '..'))
    throw new HostError('config', 'Write the repository as owner/name.');
  path = (path || DEFAULT_PATH).trim().replace(/^\/+/, '');
  if (!path || path.split('/').some(p => !p || p === '.' || p === '..'))
    throw new HostError('config', 'The file path is not valid.');
  token = (token ?? '').trim();
  if (!token) throw new HostError('config', 'Paste an access token for this repository.');
  return { id: id ?? crypto.randomUUID(), type, url: base.href.replace(/\/+$/, ''), repo, path, token };
}

export function openHost(config, fetch = globalThis.fetch.bind(globalThis)) {
  return new { github: Contents, gitea: Contents, gitlab: GitLab }[config.type](config, fetch);
}

class Host {
  constructor(config, fetch) { this.config = config; this.fetch = fetch; }

  async call(method, url, body, { accept, raw, timeout = 20_000 } = {}) {
    let response;
    try {
      response = await this.fetch(url, {
        method,
        // api.github.com lets browsers cache answers: an old share must never come back
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { ...this.auth(), ...(accept && { Accept: accept }), ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(body?.content?.length > 100_000 ? LONG : timeout),
      });
    } catch {
      throw new HostError('network', 'not reachable');
    }
    if (raw && response.ok) {
      try { return new Uint8Array(await response.arrayBuffer()); } catch { throw new HostError('network', 'connection lost'); }
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    const message = JSON.stringify(data?.message ?? data?.error ?? '');
    if (this.isConflict(response.status, message)) throw new HostError('conflict', 'changed by another device');
    if (response.status === 401) throw new HostError('auth', 'token refused or expired');
    if (response.status === 403) throw new HostError('auth', 'token not allowed, or too many requests');
    if (response.status === 404) throw new HostError('missing', 'not found');
    if (response.status === 413) throw new HostError('http', 'the file is too large for this server');
    throw new HostError('http', `server error ${response.status}`);
  }

  async read() {
    let file;
    try {
      file = await this.call('GET', this.fileUrl(true));
    } catch (error) {
      if (error.kind !== 'missing') throw error;
      // providers also answer 404 when the token cannot see the repository: only a
      // repository that answers has no file
      await this.repository();
      return { bytes: null, version: null };
    }
    if (typeof file.content !== 'string' || file.encoding !== 'base64') throw new HostError('http', 'unexpected answer');
    return { bytes: fromBase64(file.content), version: this.versionOf(file) };
  }

  download() { return this.call('GET', this.rawUrl(), null, { raw: true, timeout: LONG, accept: this.rawType }); }

  async remove() {
    try {
      // the object type gives the version of a file of any size, without its content
      const file = await this.call('GET', this.fileUrl(true), null, { accept: this.github && 'application/vnd.github.object+json', timeout: LONG });
      await this.call('DELETE', this.fileUrl(), await this.removal(file));
    } catch (error) {
      if (error.kind !== 'missing') throw error;
    }
  }

  async repository() {
    try {
      return await this.call('GET', this.repoUrl());
    } catch (error) {
      throw error.kind === 'missing'
        ? new HostError('auth', 'repository not found, or the token cannot see it') : error;
    }
  }

  async check() {
    const repo = await this.repository();
    if (!this.isPrivate(repo)) throw new HostError('public', 'This repository is public. Make it private first.');
    if (repo.permissions?.push === false) throw new HostError('auth', 'This token cannot write to the repository.');
    await this.read();
  }
}

/** GitHub, and Gitea or Forgejo, whose contents API is alike */
class Contents extends Host {
  get github() { return this.config.type === 'github'; }
  auth() {
    return this.github
      ? { Authorization: `Bearer ${this.config.token}`, Accept: 'application/vnd.github+json' }
      : { Authorization: `token ${this.config.token}`, Accept: 'application/json' };
  }
  repoUrl() {
    return `${this.github ? 'https://api.github.com' : `${this.config.url}/api/v1`}/repos/${encodePath(this.config.repo)}`;
  }
  fileUrl() { return `${this.repoUrl()}/contents/${encodePath(this.config.path)}`; }
  get rawType() { return this.github ? 'application/vnd.github.raw+json' : '*/*'; }
  rawUrl() { return this.github ? this.fileUrl() : `${this.repoUrl()}/raw/${encodePath(this.config.path)}`; }
  removal(file) { return { message: MESSAGE, sha: file.sha }; }
  versionOf(file) { return file.sha; }
  isPrivate(repo) { return repo.private === true; }
  isConflict(status) { return status === 409 || status === 422; }
  async write(bytes, version) {
    // GitHub creates and updates with PUT, Gitea creates with POST
    await this.call(this.github || version ? 'PUT' : 'POST', this.fileUrl(),
      { message: MESSAGE, content: toBase64(bytes), ...(version && { sha: version }) });
  }
}

class GitLab extends Host {
  auth() { return { 'PRIVATE-TOKEN': this.config.token }; }
  repoUrl() { return `${this.config.url}/api/v4/projects/${encodeURIComponent(this.config.repo)}`; }
  fileUrl(read) {
    return `${this.repoUrl()}/repository/files/${encodeURIComponent(this.config.path)}${read ? '?ref=HEAD' : ''}`;
  }
  rawUrl() { return `${this.fileUrl()}/raw?ref=HEAD`; }
  async removal() { return { branch: await this.defaultBranch(), commit_message: MESSAGE }; }
  async defaultBranch() { return (this.branch ??= (await this.repository()).default_branch || 'main'); }
  versionOf(file) { return file.last_commit_id; }
  isPrivate(repo) { return repo.visibility === 'private'; }
  isConflict(status, message) {
    return status === 409 || (status === 400 && /has changed|already exists|doesn't exist/i.test(message));
  }
  async write(bytes, version) {
    await this.call(version ? 'PUT' : 'POST', this.fileUrl(), {
      branch: await this.defaultBranch(), commit_message: MESSAGE, encoding: 'base64', content: toBase64(bytes),
      ...(version && { last_commit_id: version }),
    });
  }
}
