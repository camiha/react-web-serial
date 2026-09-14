export const DEFAULT_MAX_RECEIVED_DATA_COUNT = 1000;

// NOTE: received chunks are buffered and published together at this interval
// (roughly one frame) so that high baud rates do not trigger a render per chunk.
export const RECEIVE_DATA_FLUSH_INTERVAL_MS = 16;
