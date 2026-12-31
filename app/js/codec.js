// codec-share WebAssembly module (https://github.com/lcmonteiro/codec-share) in the browser.
//   codec  = await Codec.load(wasmBytes)
//   frames = codec.encode(data, stamp, needed, total)   // any `needed` frames ...
//   data   = codec.decode(frames, stamp, needed)        // ... give the data back

export class CodecError extends Error {}

const ERRORS = {
  [-1]: 'invalid arguments',
  [-2]: 'not enough independent frames',
  [-3]: 'frames do not decode with this stamp',
  [-4]: 'output buffer too small',
};

export const MESSAGE = 2; // the densest stamp kind that still depends on its seed (FULL does not)
export const MAX_NEEDED = 16;

export class Codec {
  static async load(bytes) {
    let memory;
    const badf = () => 8;
    const { instance } = await WebAssembly.instantiate(bytes, {
      wasi_snapshot_preview1: {
        random_get(ptr, size) {
          for (let at = 0; at < size; at += 65536)
            crypto.getRandomValues(new Uint8Array(memory.buffer, ptr + at, Math.min(65536, size - at)));
          return 0;
        },
        fd_write: badf, fd_seek: badf, fd_close: badf,
      },
    });
    memory = instance.exports.memory;
    instance.exports._initialize();
    return new Codec(instance.exports);
  }

  constructor(exports) {
    this.fn = exports;
    this.stampSize = exports.cs_stamp_size();
  }

  /** raw stamp generated from a 64 bit seed (BigInt) */
  stamp(seed, kind = MESSAGE) {
    return this.#with([this.stampSize], ([out]) => {
      this.#check(this.fn.cs_stamp(kind, seed, out));
      return this.#read(out, this.stampSize);
    });
  }

  encode(data, stamp, needed, total) {
    this.#checkStamp(stamp);
    const frame = this.#check(this.fn.cs_frame_size(data.length, needed));
    const size = frame * total;
    return this.#with([stamp, data, size], ([s, d, out]) => {
      this.#check(this.fn.cs_encode(s, d, data.length, needed, total, out, size));
      return Array.from({ length: total }, (_, i) => this.#read(out + i * frame, frame));
    });
  }

  decode(frames, stamp, needed) {
    this.#checkStamp(stamp);
    const frame = frames[0]?.length;
    if (!frame || frames.some(f => f.length !== frame)) throw new CodecError('frames differ in size');
    const data = new Uint8Array(frame * frames.length);
    frames.forEach((f, i) => data.set(f, i * frame));
    return this.#with([stamp, data, data.length], ([s, d, out]) => {
      const size = this.#check(this.fn.cs_decode(s, d, frame, frames.length, needed, out, data.length));
      return this.#read(out, size);
    });
  }

  #checkStamp(stamp) {
    if (stamp?.length !== this.stampSize) throw new CodecError(`a stamp has ${this.stampSize} bytes`);
  }

  #check(result) {
    if (result < 0) throw new CodecError(ERRORS[result] ?? `error ${result}`);
    return result;
  }

  // the memory can grow (and its buffer change) in any call: always take a new view
  #read(ptr, size) {
    return new Uint8Array(this.fn.memory.buffer, ptr, size).slice();
  }

  /** runs `body` with blocks of the wasm memory (bytes, or a size), wiped and freed after */
  #with(blocks, body) {
    const sizes = blocks.map(b => (typeof b === 'number' ? b : b.length));
    const ptrs = sizes.map(size => this.fn.cs_alloc(size));
    try {
      if (ptrs.includes(0)) throw new CodecError('out of memory');
      blocks.forEach((b, i) => {
        if (typeof b !== 'number') new Uint8Array(this.fn.memory.buffer, ptrs[i], b.length).set(b);
      });
      return body(ptrs);
    } finally {
      ptrs.forEach((ptr, i) => {
        if (!ptr) return;
        new Uint8Array(this.fn.memory.buffer, ptr, sizes[i]).fill(0);
        this.fn.cs_free(ptr);
      });
    }
  }
}
