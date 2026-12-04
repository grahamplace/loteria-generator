// Turns iPhone Live Photo .MOV files into still images.
//
//   pnpm live-photo:still <dir-or-files...> [--out <dir>] [--from-video]
//
// For each .MOV:
//   1. If a still with the same basename sits next to it (IMG_1234.HEIC/.JPG/
//      .PNG), that is the Live Photo's real key photo at full resolution
//      (e.g. 5712x4284 vs the video's 1920x1440). It is copied as-is.
//      --from-video skips this and always extracts from the video.
//   2. Otherwise the video's frames are scored for sharpness and the best one
//      near Apple's still-image-time marker is saved as <name>.jpg.
// Requires ffmpeg/ffprobe on PATH.

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import sharp from 'sharp';
import { findStillImageTime, parseHexdump, pickBestFrame, type MetadataPacket } from './still';

const STILL_EXTS = ['.heic', '.jpg', '.jpeg', '.png'];

function ffprobeJson(args: string[]): any {
  return JSON.parse(
    execFileSync('ffprobe', ['-v', 'quiet', '-of', 'json', ...args], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    })
  );
}

function pairedStill(mov: string): string | null {
  const stem = basename(mov, extname(mov)).toLowerCase();
  for (const f of readdirSync(dirname(mov))) {
    const ext = extname(f).toLowerCase();
    if (STILL_EXTS.includes(ext) && basename(f, extname(f)).toLowerCase() === stem)
      return join(dirname(mov), f);
  }
  return null;
}

function stillImageTime(mov: string): number | null {
  const { streams } = ffprobeJson(['-show_streams', mov]);
  const tracks: MetadataPacket[][] = [];
  for (const s of streams as { index: number; codec_tag_string: string }[]) {
    if (s.codec_tag_string !== 'mebx') continue;
    const { packets } = ffprobeJson([
      '-select_streams',
      String(s.index),
      '-show_packets',
      '-show_data',
      mov,
    ]);
    tracks.push(
      (packets ?? []).map((p: any) => ({
        ptsTime: Number(p.pts_time),
        data: parseHexdump(p.data ?? ''),
      }))
    );
  }
  return findStillImageTime(tracks);
}

async function extractBestFrame(mov: string, outFile: string) {
  const { streams, format } = ffprobeJson(['-show_streams', '-show_format', mov]);
  // The main picture track is the largest video stream; Live Photos also carry small auxiliary ones.
  const video = (streams as any[])
    .filter((s) => s.codec_type === 'video')
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!video) throw new Error('no video stream');
  const duration = Number(format.duration);
  const stillTime = stillImageTime(mov);

  const tmp = mkdtempSync(join(tmpdir(), 'live-photo-'));
  try {
    // passthrough writes exactly one PNG per decoded frame, so PNG n lines up with frame n's timestamp.
    const { frames: frameInfo } = ffprobeJson([
      '-select_streams',
      String(video.index),
      '-show_entries',
      'frame=pts_time',
      mov,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'fatal',
      '-i',
      mov,
      '-map',
      `0:${video.index}`,
      '-fps_mode',
      'passthrough',
      join(tmp, '%05d.png'),
    ]);
    const files = readdirSync(tmp)
      .filter((f) => f.endsWith('.png'))
      .sort();
    const scored = await Promise.all(
      files.map(async (f, i) => ({
        file: join(tmp, f),
        time: Number(frameInfo?.[i]?.pts_time ?? (i * duration) / files.length),
        sharpness: (await sharp(join(tmp, f)).greyscale().stats()).sharpness,
      }))
    );
    const best = pickBestFrame(scored, duration, stillTime) as (typeof scored)[number];
    await sharp(best.file).jpeg({ quality: 95 }).toFile(outFile);
    const marker = stillTime === null ? 'no still marker' : `still marker ${stillTime.toFixed(2)}s`;
    return `frame ${best.time.toFixed(2)}s of ${duration.toFixed(2)}s (${marker}), ${video.width}x${video.height}`;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  let fromVideo = false;
  let outArg: string | undefined;
  const inputs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--from-video') fromVideo = true;
    else if (args[i] === '--out') outArg = args[++i];
    else inputs.push(args[i]);
  }
  if (inputs.length === 0) {
    console.error('usage: pnpm live-photo:still <dir-or-files...> [--out <dir>] [--from-video]');
    process.exit(1);
  }

  const movs = inputs.flatMap((p) =>
    statSync(p).isDirectory()
      ? readdirSync(p)
          .filter((f) => extname(f).toLowerCase() === '.mov')
          .sort()
          .map((f) => join(p, f))
      : [p]
  );
  for (const mov of movs) {
    const outDir = outArg ?? join(dirname(mov), 'live-photo-stills');
    mkdirSync(outDir, { recursive: true });
    const paired = fromVideo ? null : pairedStill(mov);
    try {
      if (paired) {
        const dest = join(outDir, basename(paired));
        if (!existsSync(dest)) copyFileSync(paired, dest);
        console.log(`${basename(mov)} -> ${dest} (paired key photo, full resolution)`);
      } else {
        const dest = join(outDir, `${basename(mov, extname(mov))}.jpg`);
        console.log(`${basename(mov)} -> ${dest} (${await extractBestFrame(mov, dest)})`);
      }
    } catch (err) {
      console.error(`${basename(mov)}: FAILED ${(err as Error).message}`);
      process.exitCode = 1;
    }
  }
}

main();
