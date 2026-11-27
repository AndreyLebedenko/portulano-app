// Limits of the relay. They are constants, not settings: the free plan of Cloudflare is the budget
// (the numbers and their sources are in README.md). Tests import them, so a change here is checked.

/** Largest frame (PNG), bytes. K-5 (30 blocks) weighs 3.3 MB; 10 MiB leaves room for a bigger page. */
export const FRAME_MAX_BYTES = 10 * 1024 * 1024;

/** Most frames in one show. 80 × 10 MiB = 800 MiB stays under 1 GB, the Free-plan storage of one Durable Object. */
export const FRAMES_MAX = 80;

/**
 * A frame is stored in parts of this size (one row each): a row of Durable Object SQLite is limited to
 * 8 MB, and a part of 2 MiB keeps every row far from it and the memory of one read small.
 */
export const CHUNK_BYTES = 2 * 1024 * 1024;

/** Key of a part in the `chunks` table: frame number × CHUNK_KEY_SPAN + part index (parts per frame < the span). */
export const CHUNK_KEY_SPAN = 100;

/** A show is deleted this long after its last frame (or its creation, while it has no frames). */
export const SHOW_TTL_MS = 24 * 60 * 60 * 1000;

/** Random bytes of a show id and of a show secret: 128 bits each. */
export const TOKEN_BYTES = 16;

/** Frame numbers the route accepts (the path pattern in util.ts allows up to six digits). */
export const FRAME_NUMBER_MAX = 999_999;

/**
 * The key of a part is n × CHUNK_KEY_SPAN + i (show.ts). It is unique only while every frame has fewer parts than the
 * span (otherwise the last parts of frame n would collide with the first parts of frame n + 1: bytes of another frame
 * in the answer), and every key must be an exact integer. Checked when this module loads: a wrong change of a limit
 * stops the relay from starting instead of corrupting frames.
 */
export function checkChunkKeys(c: {
  frameMaxBytes: number;
  chunkBytes: number;
  chunkKeySpan: number;
  framesMax: number;
}): void {
  const { frameMaxBytes, chunkBytes, chunkKeySpan, framesMax } = c;
  for (const [name, v] of Object.entries(c)) {
    if (!Number.isInteger(v) || v < 1) throw new Error(`relay config: ${name} must be a positive integer, got ${v}`);
  }
  const parts = Math.ceil(frameMaxBytes / chunkBytes);
  if (parts >= chunkKeySpan) {
    throw new Error(`relay config: a frame of ${frameMaxBytes} bytes has ${parts} parts, but part keys allow only ${chunkKeySpan - 1} (CHUNK_KEY_SPAN)`);
  }
  if (framesMax > FRAME_NUMBER_MAX) throw new Error(`relay config: FRAMES_MAX ${framesMax} is over the largest frame number of the route (${FRAME_NUMBER_MAX})`);
  if ((framesMax + 1) * chunkKeySpan > Number.MAX_SAFE_INTEGER) throw new Error('relay config: part keys do not fit in an exact integer');
}

checkChunkKeys({ frameMaxBytes: FRAME_MAX_BYTES, chunkBytes: CHUNK_BYTES, chunkKeySpan: CHUNK_KEY_SPAN, framesMax: FRAMES_MAX });
