import { readFile } from 'node:fs/promises';
import { Codec } from '../app/js/codec.js';
import { HostError } from '../app/js/hosts.js';

export const codec = await Codec.load(await readFile(new URL('../app/codec-share.wasm', import.meta.url)));

/** repositories in memory; down: ids not answering, before: hook run ahead of each write */
export class Repos {
  files = new Map(); down = new Set(); readOnly = new Set(); before = null; downloads = [];
  #version = 0;
  key = c => (c.path === 'vault.share' ? c.id : `${c.id} ${c.path}`);
  open = config => ({
    read: async () => {
      if (this.down.has(config.id)) throw new HostError('network', 'not reachable');
      return this.files.get(this.key(config)) ?? { bytes: null, version: null };
    },
    write: async (bytes, version) => {
      await this.before?.(config.id);
      if (this.down.has(config.id) || this.readOnly.has(config.id)) throw new HostError('network', 'not reachable');
      if ((this.files.get(this.key(config))?.version ?? null) !== version) throw new HostError('conflict', 'changed');
      this.files.set(this.key(config), { bytes, version: ++this.#version });
    },
    download: async () => {
      if (this.down.has(config.id)) throw new HostError('network', 'not reachable');
      this.downloads.push(config.id);
      const file = this.files.get(this.key(config));
      if (!file) throw new HostError('missing', 'not found');
      return file.bytes;
    },
    remove: async () => {
      if (this.down.has(config.id)) throw new HostError('network', 'not reachable');
      this.files.delete(this.key(config));
    },
  });
}

export const config = (id, server = `${id}.example`) =>
  ({ id, type: 'gitea', url: `https://${server}`, repo: `me/${id}`, path: 'vault.share', token: 't' });
