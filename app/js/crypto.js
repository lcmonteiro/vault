// The coding of codec-share hides, it does not encrypt. So everything is encrypted first
// (AES-256-GCM) with a key that needs both the passphrase and the stamp.
import { concat, random, text, utf8 } from './bytes.js';

export const PBKDF2_ROUNDS = 600_000;
const SALT = 16, IV = 12, PAD = 1024;

/** 512 byte stamp with 512 bits of entropy: a codec stamp is seeded with 64 bits only, so
 *  this one takes 64 bytes from each of 8 independent stamps. It is a regular stamp file. */
export function createStamp(codec) {
  const part = codec.stampSize / 8;
  return concat(...Array.from({ length: 8 }, (_, i) => {
    const seed = new DataView(random(8).buffer).getBigUint64(0);
    return codec.stamp(seed).slice(i * part, (i + 1) * part);
  }));
}

/** AES key from the passphrase, and the stamp when given */
export async function deriveKey(passphrase, salt, stamp = new Uint8Array()) {
  const base = await crypto.subtle.importKey('raw', utf8(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const slow = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ROUNDS }, base, 256));
  const joint = await crypto.subtle.importKey('raw', concat(slow, stamp), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8(stamp.length ? 'vault/data' : 'vault/device') },
    joint, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** passphrase + stamp, remembering the (slow) key of each salt */
export class Keys {
  #cache = new Map();
  #passphrase; #stamp;
  constructor(passphrase, stamp) { this.#passphrase = passphrase; this.#stamp = stamp; }
  get(salt) {
    const id = salt.join();
    if (!this.#cache.has(id)) this.#cache.set(id, deriveKey(this.#passphrase, salt, this.#stamp));
    return this.#cache.get(id);
  }
}

export const newSalt = () => random(SALT);

/** salt | iv | ciphertext; the text is padded so its size says little about the content */
export async function seal(value, keys, salt, bound = new Uint8Array()) {
  const plain = utf8(JSON.stringify(value));
  const padded = new Uint8Array(Math.ceil((plain.length + 1) / PAD) * PAD).fill(32);
  padded.set(plain);
  const iv = random(IV);
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: concat(salt, bound) }, await keys.get(salt), padded);
  return concat(salt, iv, new Uint8Array(data));
}

export async function unseal(bytes, keys, bound = new Uint8Array()) {
  const salt = bytes.slice(0, SALT), iv = bytes.slice(SALT, SALT + IV);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: concat(salt, bound) }, await keys.get(salt), bytes.slice(SALT + IV));
  return { value: JSON.parse(text(new Uint8Array(plain))), salt };
}
