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
