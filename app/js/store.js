// What this device remembers: repositories, tokens and stamp, sealed with the passphrase.
import { fromBase64, toBase64 } from './bytes.js';
import { Keys, newSalt, seal, unseal } from './crypto.js';

const KEY = 'vault.device';

export class Store {
  #last = {}; // the key of the last passphrase: deriving it is slow on purpose
  constructor(storage = globalThis.localStorage) { this.storage = storage; }
  get exists() { return this.storage.getItem(KEY) !== null; }

  #keys(passphrase) {
    if (this.#last.passphrase !== passphrase) this.#last = { passphrase, keys: new Keys(passphrase), salt: newSalt() };
    return this.#last;
  }

  /** setup: what an unfinished setup needs to go on, tokens included, sealed like the rest */
  async save({ configs, stamp, setup = null }, passphrase) {
    const { keys, salt } = this.#keys(passphrase);
    const sealed = await seal({ configs, stamp: stamp && toBase64(stamp), setup }, keys, salt);
    this.storage.setItem(KEY, toBase64(sealed));
  }

  /** null for a wrong passphrase */
  async load(passphrase) {
    const bytes = fromBase64(this.storage.getItem(KEY));
    const { keys } = this.#keys(passphrase);
    try {
      const { value, salt } = await unseal(bytes, keys);
      this.#last.salt = salt;
      return { configs: value.configs, stamp: value.stamp && fromBase64(value.stamp), setup: value.setup ?? null };
    } catch {
      this.#last = {};
      return null;
    }
  }

  /** drops the key from the memory */
  forgetKey() { this.#last = {}; }
  clear() { this.#last = {}; this.storage.removeItem(KEY); }
}
