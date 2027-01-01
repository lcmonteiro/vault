// What this device remembers: repositories, tokens and stamp, sealed with the passphrase.
import { fromBase64, toBase64 } from './bytes.js';
import { Keys, newSalt, seal, unseal } from './crypto.js';

const KEY = 'vault.device';

export class Store {
  constructor(storage = globalThis.localStorage) { this.storage = storage; }
  get exists() { return this.storage.getItem(KEY) !== null; }
  async save({ configs, stamp }, passphrase) {
    const sealed = await seal({ configs, stamp: toBase64(stamp) }, new Keys(passphrase), newSalt());
    this.storage.setItem(KEY, toBase64(sealed));
  }
  /** null for a wrong passphrase */
  async load(passphrase) {
    const bytes = fromBase64(this.storage.getItem(KEY));
    try {
      const { value } = await unseal(bytes, new Keys(passphrase));
      return { configs: value.configs, stamp: fromBase64(value.stamp) };
    } catch { return null; }
  }
  clear() { this.storage.removeItem(KEY); }
}
