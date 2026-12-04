---
name: live-photo-still
description: Use when a customer's photo folder contains .MOV files, usually iPhone Live Photos downloaded from a shared iCloud album, and they need to become still images before labeling or uploading cards.
---

# Live Photo .MOV → still image

iCloud shared-album downloads turn each Live Photo into a `.MOV`, usually with a
same-named `.HEIC` beside it (`IMG_2033.HEIC` + `IMG_2033.MOV`).

## Run

```bash
pnpm live-photo:still "<folder>" [--out "<dir>"] [--from-video]
```

- Default output: `<folder>/live-photo-stills/`.
- Takes a folder (every `.MOV` in it) or individual `.MOV` paths.
- Needs `ffmpeg`/`ffprobe` on PATH (`brew install ffmpeg`).

## What "best frame" means here

1. **Paired still exists → use it.** The `.HEIC`/`.JPG`/`.PNG` with the same
   basename _is_ the key photo the phone chose, at full resolution (e.g.
   5712×4284 vs 1920×1440 in the video). It is copied as-is. The app accepts HEIC.
2. **No paired still → extract from the video.** Live Photo videos carry
   Apple's `still-image-time` marker: a one-sample metadata track whose
   timestamp is when the shutter fired. The script scores every frame within
   ±0.2s of it for sharpness (`sharp` stats) and keeps the sharpest as a
   quality-95 JPEG. With no marker (a regular video), it skips the first and
   last 15% and keeps the sharpest frame.

`--from-video` forces path 2 even when a paired still exists, for when the
paired still is blurry or a better moment is in the clip.

## After running

- Look at every output (downscale with `sips -Z 600` and Read it). A sharp
  frame can still be eyes-closed or mid-blink; re-run with `--from-video` or
  pick by hand if so.
- When labeling the folder (`label-loteria-images` skill), use the stills and
  skip the `.MOV`s so each photo is counted once.

## Code

`scripts/live-photo-still/extract.ts` (CLI) and `still.ts` (marker parsing and
frame choice, tested in `still.test.ts`).
