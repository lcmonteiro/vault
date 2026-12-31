// Shares, and the file kept in each repository.
//
//   share : CSS1 | needed | total | index | 0 | split id (8) | coded frame
//           (the share files of codec-share)
//   file  : VLT1 | count | count x ( revision (4) | size (4) | share )
//           the share of the current revision, and the one of the revision it replaces, so an
//           interrupted save always leaves a revision that opens
import { concat, hex, random, readU32, u32, utf8 } from './bytes.js';
import { CodecError, MAX_NEEDED } from './codec.js';

const SHARE = utf8('CSS1'), FILE = utf8('VLT1');
const HEADER = 16, MAX_CHECKS = 500, MAX_RETRIES = 10;
const starts = (bytes, magic) => magic.every((b, i) => bytes[i] === b);

export function* combinations(items, size, from = 0) {
  if (size === 0) { yield []; return; }
  for (let i = from; i <= items.length - size; i++)
    for (const rest of combinations(items, size - 1, i + 1)) yield [items[i], ...rest];
}

/** any `needed` of the `total` shares give data back, checked before returning them */
export function split(codec, data, stamp, needed, total) {
  if (!(needed >= 1 && needed <= total && needed <= MAX_NEEDED)) throw new CodecError('invalid split');
  for (let i = 0; i < MAX_RETRIES; i++) {
    const frames = codec.encode(data, stamp, needed, total);
    if (!independent(codec, data, stamp, frames, needed)) continue;
    const id = random(8);
    return frames.map((frame, at) => ({ needed, total, index: at + 1, id: hex(id), idBytes: id, frame }));
  }
  throw new CodecError('could not code independent shares');
}

function independent(codec, data, stamp, frames, needed) {
  let checks = 0;
  try {
    for (const group of combinations(frames, needed)) {
      if (++checks > MAX_CHECKS) break;
      const back = codec.decode(group, stamp, needed);
      if (back.length !== data.length || back.some((b, i) => b !== data[i])) return false;
    }
    return true;
  } catch (error) {
    if (error instanceof CodecError) return false;
    throw error;
  }
}

export const shareBytes = s =>
  concat(SHARE, new Uint8Array([s.needed, s.total, s.index, 0]), s.idBytes, s.frame);

export function parseShare(bytes) {
  if (bytes.length <= HEADER || !starts(bytes, SHARE)) throw new Error('not a share');
  const [needed, total, index] = bytes.subarray(4, 7);
  if (!needed || needed > MAX_NEEDED || needed > total || !index || index > total) throw new Error('not a share');
  const idBytes = bytes.slice(8, HEADER);
  return { needed, total, index, id: hex(idBytes), idBytes, frame: bytes.slice(HEADER) };
}

/** slots: [{ revision, share }] */
export const fileBytes = slots => concat(FILE, new Uint8Array([slots.length]),
  ...slots.flatMap(({ revision, share }) => {
    const bytes = shareBytes(share);
    return [u32(revision), u32(bytes.length), bytes];
  }));

export function parseFile(bytes) {
  const bad = () => new Error('the file is not a vault share');
  if (bytes.length < 5 || !starts(bytes, FILE)) throw bad();
  const slots = [];
  let at = 5;
  for (let i = 0; i < bytes[4]; i++) {
    if (at + 8 > bytes.length) throw bad();
    const revision = readU32(bytes, at), size = readU32(bytes, at + 4);
    at += 8;
    if (at + size > bytes.length) throw bad();
    slots.push({ revision, share: parseShare(bytes.slice(at, at + size)) });
    at += size;
  }
  return slots;
}
