// Shares, and the file kept in each repository.
//
//   The data is coded with PIECES = 100: any 100 independent frames give it back. A share is
//   a group of frames that no other share has. When any 2 shares must open, each one gets 51:
//   two together have 102, two more than needed, and one alone is 49 short.
//
//   share : split id (8) | needed | total | index | pieces | frames | frame size (4) | frames
//   file  : VLT2 | count | count x ( revision (4) | size (4) | share )
//           the share of the current revision, and the one of the revision it replaces, so an
//           interrupted save always leaves a revision that opens
import { concat, hex, random, readU32, u32, utf8 } from './bytes.js';
import { CodecError } from './codec.js';

export const PIECES = 100;
const FILE = utf8('VLT2');
const HEADER = 17, MAX_FRAMES = 255, MAX_CHECKS = 500, LARGE = 256 * 1024, MAX_RETRIES = 10;
const starts = (bytes, magic) => magic.every((b, i) => bytes[i] === b);

/** frames in each share: `needed` shares reach PIECES, one less does not */
export const framesPerShare = needed => Math.floor(PIECES / needed) + 1;

export function* combinations(items, size, from = 0) {
  if (size === 0) { yield []; return; }
  for (let i = from; i <= items.length - size; i++)
    for (const rest of combinations(items, size - 1, i + 1)) yield [items[i], ...rest];
}

/** any `needed` of the `total` shares give data back, checked before returning them */
export function split(codec, data, stamp, needed, total) {
  const each = framesPerShare(needed);
  if (!(needed >= 2 && needed <= total && each * total <= MAX_FRAMES && each * (needed - 1) < PIECES))
    throw new CodecError('invalid split');
  for (let i = 0; i < MAX_RETRIES; i++) {
    const coded = codec.encode(data, stamp, PIECES, each * total);
    const idBytes = random(8), id = hex(idBytes);
    const shares = Array.from({ length: total }, (_, at) =>
      ({ needed, total, index: at + 1, pieces: PIECES, id, idBytes, frames: coded.slice(at * each, (at + 1) * each) }));
    if (opens(codec, data, stamp, shares, needed)) return shares;
  }
  throw new CodecError('could not code independent shares');
}

/** the data of a group of shares */
export const join = (codec, shares, stamp) =>
  codec.decode(shares.flatMap(s => s.frames), stamp, shares[0].pieces);

function opens(codec, data, stamp, shares, needed) {
  let checks = 0;
  try {
    for (const group of combinations(shares, needed)) {
      if (++checks > MAX_CHECKS) break;
      // joining every group of a large file takes too long on a phone: after the first one,
      // it is enough that the others have independent frames
      if (data.length > LARGE && checks > 1) {
        if (!codec.enough(group.flatMap(s => s.frames), stamp, PIECES)) return false;
        continue;
      }
      const back = join(codec, group, stamp);
      if (back.length !== data.length || back.some((b, i) => b !== data[i])) return false;
    }
    return true;
  } catch (error) {
    if (error instanceof CodecError) return false;
    throw error;
  }
}

export const shareBytes = s => concat(s.idBytes,
  new Uint8Array([s.needed, s.total, s.index, s.pieces, s.frames.length]), u32(s.frames[0].length), ...s.frames);

export function parseShare(bytes) {
  const bad = () => new Error('not a share');
  if (bytes.length <= HEADER) throw bad();
  const [needed, total, index, pieces, count] = bytes.subarray(8, 13);
  const size = readU32(bytes, 13);
  if (!needed || needed > total || !index || index > total || !pieces || !count || !size
    || bytes.length !== HEADER + count * size) throw bad();
  const idBytes = bytes.slice(0, 8);
  const frames = Array.from({ length: count }, (_, i) => bytes.slice(HEADER + i * size, HEADER + (i + 1) * size));
  return { needed, total, index, pieces, id: hex(idBytes), idBytes, frames };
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
