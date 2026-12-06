// Pure helpers for picking the best still frame out of an iPhone Live Photo
// video. Kept free of I/O so they can be unit tested.

/** One packet from a QuickTime metadata ("mebx") track, as ffprobe reports it. */
export interface MetadataPacket {
  ptsTime: number;
  /** Raw packet bytes. */
  data: Uint8Array;
}

/**
 * Live Photo videos carry a one-sample metadata track holding Apple's
 * `com.apple.quicktime.still-image-time` key. The sample is a 9-byte item
 * (4-byte size = 9, 4-byte key id, 1-byte int8 value of -1), and its
 * timestamp is the moment the camera took the key photo. Returns that
 * timestamp, or null when no track looks like the marker.
 */
export function findStillImageTime(tracks: MetadataPacket[][]): number | null {
  for (const packets of tracks) {
    if (packets.length !== 1) continue;
    const { data, ptsTime } = packets[0];
    if (data.length < 9) continue;
    const size = (data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3];
    if (size === 9 && data[8] === 0xff) return ptsTime;
  }
  return null;
}

/** Parses ffprobe's `-show_data` hexdump lines back into bytes. */
export function parseHexdump(dump: string): Uint8Array {
  const bytes: number[] = [];
  for (const line of dump.split('\n')) {
    const match = line.match(/^[0-9a-f]{8}:\s((?:[0-9a-f]{2,4}\s?)+)/i);
    if (!match) continue;
    const hex = match[1].replace(/\s+/g, '');
    for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  }
  return Uint8Array.from(bytes);
}

export interface ScoredFrame {
  time: number;
  sharpness: number;
}

/**
 * Picks the frame to keep. With a still-image-time marker, only frames within
 * `windowSec` of it are candidates (the marker is the photo the user saw; a
 * neighbour only wins if it is sharper, e.g. the marked frame has motion blur).
 * Without one, the first and last 15% are dropped (the phone is usually still
 * moving into or out of the shot) and the sharpest remaining frame wins.
 */
export function pickBestFrame(
  frames: ScoredFrame[],
  duration: number,
  stillTime: number | null,
  windowSec = 0.2
): ScoredFrame {
  if (frames.length === 0) throw new Error('no frames to choose from');
  let candidates =
    stillTime === null
      ? frames.filter((f) => f.time >= duration * 0.15 && f.time <= duration * 0.85)
      : frames.filter((f) => Math.abs(f.time - stillTime) <= windowSec);
  if (candidates.length === 0) candidates = frames;
  return candidates.reduce((best, f) => (f.sharpness > best.sharpness ? f : best));
}
