// The vault: entries sealed, split in one share per host, and read back from any `needed`.
import { concat, u32 } from './bytes.js';
import { Keys, newSalt, seal, unseal } from './crypto.js';
import { combinations, fileBytes, join, parseFile, split } from './shares.js';
import { nameOf, serverOf } from './hosts.js';
import { dropFile, readFile, storeFile } from './files.js';

export class VaultError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

const MAX_GROUPS = 200, ATTEMPTS = 4;
const bound = (revision, needed, total) => concat(u32(revision), new Uint8Array([needed, total]));
const pause = ms => new Promise(done => setTimeout(done, ms));

/** more than half of the shares: two devices can never both complete a different save, and
 *  any group able to open the vault holds at least one share of the last save */
export const minNeeded = total => Math.max(2, Math.floor(total / 2) + 1);

/** the reason this set of hosts is not acceptable, or null */
export function problem(configs, needed) {
  if (configs.length < 2) return 'Add at least two repositories, on different providers.';
  if (needed < minNeeded(configs.length) || needed > configs.length) return 'Choose how many repositories open the vault.';
  const places = new Set(), servers = new Map();
  for (const c of configs) {
    const place = [serverOf(c), c.repo.toLowerCase(), c.path].join(' ');
    if (places.has(place)) return `${c.repo} is there twice.`;
    places.add(place);
    servers.set(serverOf(c), (servers.get(serverOf(c)) ?? 0) + 1);
  }
  for (const [server, count] of servers)
    if (count >= needed) return `${server} would hold ${count} shares, enough to rebuild the vault. Use another provider.`;
  return null;
}

export class Vault {
  /** open: config -> host */
  constructor({ codec, configs, passphrase, stamp, open }) {
    Object.assign(this, { codec, configs, stamp, open });
    this.keys = new Keys(passphrase, stamp);
    this.hosts = new Map();
    this.own = new Set(); // splits written here, when incomplete they are no one else's
    this.entries = [];
    this.current = null; // { revision, needed, total, id }
    this.status = new Map(); // host id -> { ok, message, revision, index, size, peek }
  }

  host(config) {
    if (!this.hosts.has(config)) this.hosts.set(config, this.open(config));
    return this.hosts.get(config);
  }

  /** reads the hosts and opens the newest revision; found is null for no vault at all */
  async #read(configs) {
    const files = await Promise.all(configs.map(async config => {
      try {
        const { bytes, version } = await this.host(config).read();
        return { config, version, slots: bytes ? parseFile(bytes) : [], size: bytes?.length ?? 0 };
      } catch (error) {
        return { config, error, slots: [] };
      }
    }));

    const splits = new Map();
    for (const { slots } of files) for (const { revision, share } of slots) {
      const { id, needed, total, index } = share;
      const key = [revision, id, needed, total].join();
      if (!splits.has(key)) splits.set(key, { revision, id, needed, total, shares: new Map() });
      splits.get(key).shares.set(index, share);
    }
    const order = [...splits.values()].sort((a, b) => b.revision - a.revision || (a.id < b.id ? 1 : -1));

    let found = null, refused = false;
    for (const s of order) {
      if (s.shares.size < s.needed) continue;
      found = await this.#open(s);
      if (found) break;
      refused = true;
    }
    const newer = order.filter(s => !this.own.has(s.id) && s.revision > (found?.revision ?? 0));
    const failed = files.filter(f => f.error);

    if (!found) {
      this.#note(files);
      if (refused) throw new VaultError('key', 'The shares do not open. Wrong passphrase or stamp.');
      if (failed.length) throw new VaultError('hosts', `Not enough shares to open the vault. ${describe(failed)}`);
      if (order.length) throw new VaultError('hosts', `The vault needs ${order[0].needed} shares and these repositories hold fewer. Add the missing ones.`);
    }
    return { files, found, newer, last: order[0]?.revision ?? 0 };
  }

  async #open(s) {
    let tries = 0;
    // a host may return a damaged share: any good group is enough, AES-GCM tells which is
    for (const group of combinations([...s.shares.values()], s.needed)) {
      if (++tries > MAX_GROUPS) break;
      try {
        const data = join(this.codec, group, this.stamp);
        const { value, salt } = await unseal(data, this.keys, bound(s.revision, s.needed, s.total));
        return { ...s, entries: value.entries, salt };
      } catch { /* next group */ }
    }
    return null;
  }

  #note(files, revision) {
    this.status = new Map(files.map(({ config, error, slots, size }) => {
      // without a revision nothing opened: tell which hosts did answer
      const slot = revision ? slots.find(s => s.revision === revision) : slots[0];
      return [config.id, error ? { ok: false, message: error.message }
        : { ok: !!slot, message: slot ? (revision ? 'up to date' : 'answered') : slots.length ? 'older share' : 'no share yet', size,
            revision: slots[0]?.revision, index: slots[0]?.share.index, frames: slots[0]?.share.frames.length,
            pieces: slots[0]?.share.pieces, peek: slots[0]?.share.frames[0].slice(0, 96) }];
    }));
  }

  /** opens the vault, throws when there is none */
  async load() {
    const { files, found, newer } = await this.#read(this.configs);
    if (!found) throw new VaultError('empty', 'There is no vault in these repositories.');
    // a read that started before a save and ended after it brings nothing new
    if (this.current && found.revision < this.current.revision) return this.entries;
    this.#accept(found);
    this.#note(files, found.revision);
    this.newer = newer.length > 0;
    return this.entries;
  }

  #accept({ entries, revision, needed, total, id }) {
    this.entries = entries;
    this.current = { revision, needed, total, id };
  }

  /** first save, only where there is nothing */
  async create(needed) {
    const reason = problem(this.configs, needed);
    if (reason) throw new VaultError('config', reason);
    const { files, found } = await this.#read(this.configs).catch(error => {
      if (error.kind === 'key') throw new VaultError('exists', 'These repositories already hold a vault. Open it instead, or use other file paths.');
      throw error;
    });
    if (found || files.some(f => f.slots.length)) throw new VaultError('exists', 'These repositories already hold a vault. Open it instead.');
    const failed = files.filter(f => f.error);
    if (failed.length) throw new VaultError('hosts', `Every repository must answer to create the vault. ${describe(failed)}`);
    // all of them: a new vault starts complete
    const { done } = await this.#write(files, { revision: 1, entries: [], salt: newSalt(), needed, base: null });
    if (done.length < files.length) throw new VaultError('hosts', `The vault was not created. ${describe(files.filter(f => f.error))}`);
  }

  // files, see files.js: first the content goes to the hosts, then its entry to the vault
  #place(configs = this.configs, needed = this.current.needed) {
    return { codec: this.codec, stamp: this.stamp, open: this.open, configs, needed };
  }

  /** files: [{ name, type, bytes }] */
  async addFiles(files, { progress, force } = {}) {
    const place = this.#place(), added = [];
    if (this.current.total !== place.configs.length) throw new VaultError('config', 'This vault uses other repositories now. Update them in Settings.');
    try {
      for (const { name, type, bytes } of files) {
        progress?.(added.length + 1, name);
        added.push({ id: crypto.randomUUID(), kind: 'file', name, type, size: bytes.length, added: Date.now(), ...await storeFile(place, bytes) });
      }
      // `like`: the shares were made for these hosts, another device may have changed them
      await this.save(entries => [...entries, ...added], { force, like: { total: place.configs.length, needed: place.needed } });
    } catch (error) {
      if (!this.entries.some(e => added.some(a => a.id === e.id))) await Promise.all(added.map(f => dropFile(place, f)));
      throw error;
    }
  }

  readFile(entry) { return readFile(this.#place(), entry); }

  async removeFile(entry, options) {
    await this.save(entries => entries.filter(e => e.id !== entry.id), options);
    await dropFile(this.#place(), entry);
  }

  /** the shares of the files depend on the hosts: with other hosts, they are made again */
  async moveTo(configs, needed, options = {}) {
    const from = this.#place(), to = this.#place(configs, needed), moved = new Map();
    const reason = problem(configs, needed);
    if (reason) throw new VaultError('config', reason);
    const old = this.entries.filter(e => e.kind === 'file');
    try {
      for (const entry of old) {
        options.progress?.(moved.size + 1, old.length);
        moved.set(entry.id, await storeFile(to, await readFile(from, entry)));
      }
      await this.save(entries => entries.map(e => {
        if (e.kind !== 'file') return e;
        if (!moved.has(e.id)) throw new VaultError('files', 'Another device added a file meanwhile. Reload and try again.');
        return { ...e, ...moved.get(e.id) };
      }), { ...options, configs, needed });
    } catch (error) {
      await Promise.all([...moved.values()].map(f => dropFile(to, f)));
      throw error;
    }
    await Promise.all(old.map(f => dropFile(from, f)));
  }

  /**
   * reads the latest entries, applies `change` to them and writes everything
   *   configs, needed  a new set of hosts, kept in `this` only when the save completes
   *   like             { needed, total } the vault must still have
   *   force            save over a newer revision that does not open from here
   */
  async save(change, { configs = this.configs, needed, like, force = false } = {}) {
    const moving = configs !== this.configs || needed !== undefined;
    for (let attempt = 1; ; attempt++) {
      const all = [...this.configs.filter(c => !configs.some(n => n.id === c.id)), ...configs];
      const { files, found, newer, last } = await this.#read(all);
      if (!found) throw new VaultError('empty', 'There is no vault in these repositories.');
      if (newer.length && !force) throw new VaultError('newer',
        'A newer save exists that these repositories cannot open. Another device may have changed the repositories, or its save was interrupted.');
      if (!moving && found.total !== configs.length) throw new VaultError('config',
        `This vault now uses ${found.total} repositories and this device knows ${configs.length}. Update them in Settings.`);
      if (like && (like.total !== found.total || like.needed !== found.needed)) throw new VaultError('config', 'Another device changed the repositories meanwhile. Reload and try again.');
      const wanted = needed ?? found.needed;
      const reason = problem(configs, wanted);
      if (reason) throw new VaultError('config', reason);
      const targets = files.filter(f => configs.includes(f.config));
      const known = new Set(this.configs.map(c => c.id));
      const taken = targets.find(f => !known.has(f.config.id) && f.slots.length && !f.slots.some(s => s.share.id === found.id));
      if (taken) throw new VaultError('exists', `${taken.config.repo} already holds another vault in ${taken.config.path}. Use another file path.`);

      const entries = change(structuredClone(found.entries));
      const revision = last + 1;
      const { done, id } = await this.#write(targets, { revision, entries, salt: found.salt, needed: wanted, base: found.id });
      if (done.length >= wanted) {
        this.configs = configs;
        this.#accept({ entries, revision, needed: wanted, total: configs.length, id });
        this.#note(targets, revision);
        this.newer = false;
        return entries;
      }
      const failed = targets.filter(f => f.error);
      if (attempt < ATTEMPTS && failed.some(f => f.error.kind === 'conflict')) {
        await pause(attempt * 300 + Math.random() * 500);
        continue;
      }
      throw new VaultError('hosts', `Not saved, the previous version is intact. ${describe(failed)}`);
    }
  }

  async #write(files, { revision, entries, salt, needed, base }) {
    const total = files.length;
    const data = await seal({ entries }, this.keys, salt, bound(revision, needed, total));
    const shares = split(this.codec, data, this.stamp, needed, total);
    this.own.add(shares[0].id);
    const done = await Promise.all(files.map(async (file, i) => {
      if (file.error) return false; // its version is unknown, writing could destroy a share
      const kept = file.slots.filter(s => s.share.id === base);
      const slots = [{ revision, share: shares[i] }, ...kept];
      const bytes = fileBytes(slots);
      try {
        await this.host(file.config).write(bytes, file.version);
        Object.assign(file, { slots, size: bytes.length });
        return true;
      } catch (error) {
        file.error = error;
        return false;
      }
    }));
    return { done: done.filter(Boolean), id: shares[0].id };
  }
}

const describe = files => files.map(f => `${nameOf(f.config)}, ${f.config.repo}: ${f.error.message}.`).join(' ');
