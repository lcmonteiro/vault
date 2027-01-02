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

  /** only one frame at a time is in the wasm memory, files can be large */
  encode(data, stamp, needed, total) {
    this.#checkStamp(stamp);
    const size = this.#check(this.fn.cs_frame_size(data.length, needed));
    const encoder = this.#with([stamp, data], ([s, d]) => this.#check(this.fn.cs_encoder_new(s, d, data.length, needed)));
    try {
      return this.#with([size], ([out]) => Array.from({ length: total }, () => {
        this.#check(this.fn.cs_encoder_pop(encoder, 1, out, size));
        return this.#read(out, size);
      }));
    } finally { this.fn.cs_encoder_free(encoder); }
  }

  decode(frames, stamp, needed) {
    const size = needed * (frames[0]?.length ?? 0);
    return this.#decoder(frames, stamp, needed, decoder =>
      this.#with([size], ([out]) => this.#read(out, this.#check(this.fn.cs_decoder_pop(decoder, out, size)))));
  }

  /** do these frames decode? The mix of a frame depends only on its last 4 bytes, the seed,
   *  so this needs no more than the seeds, whatever the size of the frames */
  enough(frames, stamp, needed) {
    const seeds = frames.map(f => { const short = new Uint8Array(8); short.set(f.subarray(-4), 4); return short; });
    return this.#decoder(seeds, stamp, needed, decoder => this.fn.cs_decoder_size(decoder) >= needed);
  }

  #decoder(frames, stamp, needed, body) {
    this.#checkStamp(stamp);
    const size = frames[0]?.length;
    if (!size || frames.some(f => f.length !== size)) throw new CodecError('frames differ in size');
    const decoder = this.#with([stamp], ([s]) => this.#check(this.fn.cs_decoder_new(s, needed, size)));
    try {
      for (const frame of frames)
        if (this.#with([frame], ([f]) => this.#check(this.fn.cs_decoder_push(decoder, f, 1))) >= needed) break;
      return body(decoder);
    } finally { this.fn.cs_decoder_free(decoder); }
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
