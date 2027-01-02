// Confidential files. Each one has its own key, kept in its vault entry, and its own shares:
// one file per repository, in the folder <vault file>.files, written once and never changed.
//   entry : { id, kind: 'file', name, type, size, added, note, blob, key }
import { concat, fromBase64, hex, random, readU32, toBase64, u32, utf8 } from './bytes.js';
import { combinations, fileBytes, join, parseFile, split } from './shares.js';
import { nameOf } from './hosts.js';

export const MAX_FILE = 10 * 1024 * 1024;
const IV = 12, TRIES = 3;
const pause = ms => new Promise(done => setTimeout(done, ms));

const at = (config, blob) => ({ ...config, path: `${config.path}.files/${blob}` });

/** the size is rounded up, by 6% at most over a few KB, so it does not identify the file */
export function padded(size) {
  const step = Math.max(1024, 2 ** (Math.floor(Math.log2(size)) - 4));
  return Math.ceil(size / step) * step;
}

const aes = (key, use) => crypto.subtle.importKey('raw', key, 'AES-GCM', false, [use]);

async function seal(bytes, blob) {
  const key = random(32), iv = random(IV);
  const plain = new Uint8Array(padded(bytes.length + 4));
  plain.set(u32(bytes.length));
  plain.set(bytes, 4);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(blob) }, await aes(key, 'encrypt'), plain);
  return { key: toBase64(key), data: concat(iv, new Uint8Array(data)) };
}

async function unseal(data, { blob, key }) {
  const plain = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.slice(0, IV), additionalData: utf8(blob) }, await aes(fromBase64(key), 'decrypt'), data.subarray(IV)));
  return plain.slice(4, 4 + readU32(plain, 0));
}

/** writes the shares to every host: a file is never changed later, so it must start complete */
export async function storeFile({ codec, stamp, configs, needed, open }, bytes) {
  if (bytes.length > MAX_FILE) throw new Error('Files can have up to 10 MB.');
  const blob = hex(random(16));
  const { key, data } = await seal(bytes, blob);
  const shares = split(codec, data, stamp, needed, configs.length);
  const results = await Promise.allSettled(configs.map(async (config, i) => {
    const share = fileBytes([{ revision: 1, share: shares[i] }]);
    for (let n = 1; ; n++) {
      try { return await open(at(config, blob)).write(share, null); } catch (error) {
        // the provider was busy with another commit
        if (error.kind !== 'conflict' || n === TRIES) throw error;
        await pause(n * 500);
      }
    }
  }));
  const failed = configs.flatMap((c, i) => (results[i].reason ? [`${nameOf(c)}: ${results[i].reason.message}.`] : []));
  if (failed.length) {
    await dropFile({ configs, open }, { blob });
    throw new Error(`Every provider must take its part of the file. ${failed.join(' ')}`);
  }
  return { blob, key };
}

/** the content, from as few hosts as needed */
export async function readFile({ codec, stamp, configs, needed, open }, entry) {
  const shares = new Map(), failed = [];
  let rest = [...configs];
  while (rest.length) {
    const wanted = Math.max(1, needed - shares.size);
    await Promise.all(rest.slice(0, wanted).map(async config => {
      try {
        const [{ share }] = parseFile(await open(at(config, entry.blob)).download());
        shares.set(share.index, share);
      } catch (error) { failed.push(`${nameOf(config)}: ${error.message}.`); }
    }));
    rest = rest.slice(wanted);
    if (shares.size < needed) continue;
    for (const group of combinations([...shares.values()], needed)) {
      try { return await unseal(join(codec, group, stamp), entry); } catch { /* a damaged share, try others */ }
    }
  }
  throw new Error(`The file does not open from here. ${failed.join(' ')}`.trim());
}

/** best effort: what stays is a share that nothing opens, as its key is gone with the entry */
export const dropFile = ({ configs, open }, { blob }) =>
  Promise.allSettled(configs.map(async config => open(at(config, blob)).remove()));
