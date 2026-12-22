---
name: swap-card-background
description: Use when a Lotería card should keep the customer's artwork exactly as supplied but needs a Lotería-style background, e.g. a logo, crest or character whose AI illustration was blocked ([content_blocked]), or an "original photo" card with a plain white or black background that looks out of place on an illustrated board.
---

# Swap a card's background, keep the artwork

Cuts the artwork off its flat background and puts it on paper-grain blue, yellow
or pink at card size (1024×1536). Runs locally with `sharp`: no AI, no cost, and
the artwork is not redrawn.

A PNG that is already transparent is placed as is; the cut-out options are ignored.
Otherwise it needs a background of roughly one colour. It cannot cut a person out of a
busy photo.

## Run

```bash
node .claude/skills/swap-card-background/scripts/swap-background.mjs "<input>" "<output.png>" [options]
```

Convert HEIC to JPEG first (`sips -s format jpeg`).

| Option                     | Use it when                                                                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `--bg blue`                | Choosing the new colour: `blue` (default), `yellow`, `pink` or `#rrggbb`. Pick one that contrasts with the art.                              |
| `--crop x,y,w,h`           | Trimming edge lines or an unfinished part of the art. Fractions from 0 to 1.                                                                 |
| `--erase x,y,w,h`          | Removing trademark text, a card number or a printed label. Repeatable. Fractions of the picture after `--quad` and `--crop`.                 |
| `--quad "x,y x,y x,y x,y"` | The art is a photo of a tilted card. Give the corners of the inner picture in source pixels: top-left, top-right, bottom-right, bottom-left. |
| `--by-hue`                 | The old background is one colour with light and dark patches. `--tolerance` is then in degrees of hue; start at 14.                          |
| `--tolerance 38`           | Raise it if old background is left behind; lower it if the art is being eaten.                                                               |
| `--seal 16`                | The art is the same colour as the background (black on black) and the swap leaks in through gaps in its outline.                             |
| `--outline 7`              | Keeping a rim of the old background as an ink outline. Good with dark backgrounds.                                                           |
| `--keep-holes`             | Enclosed areas in the background colour belong to the art. By default they are swapped too.                                                  |
| `--min-hole 0.0004`        | Small enclosed gaps still show the old colour: lower it.                                                                                     |
| `--anchor bottom`          | A bust or torso that should run off the bottom of the card.                                                                                  |

## Steps

1. Look at the source image. Note the background colour, any text to remove, and
   whether the art shares the background's colour.
2. Run the script, then **open the output and look at it**. Crop in on the edges
   and on anything near an `--erase` box: a box that is too big nicks the outline.
3. Adjust and rerun. It takes a few seconds.
4. Put it on the card with the `loteria-admin` tool `replace_illustration`
   (`cardId`, absolute `path`), then check `board_contact_sheet`.

The script warns when the source is under 500px wide. The art will look soft in
print, so say so and suggest asking the customer for a larger image.

## Worked examples

```bash
# Crest on white: drop a line on the left edge and the trademark text
swap-background.mjs crest.jpg out.png --crop 0.01,0,0.99,1 --erase 0.4,0.97,0.3,0.03

# Dark character on black: seal the body, keep a black outline, run off the bottom
swap-background.mjs hero.jpg out.png --bg yellow --crop 0,0,1,0.8 --anchor bottom \
  --seal 16 --outline 7 --keep-holes

# Photo of a tilted card on textured teal: straighten, drop the number and label
swap-background.mjs card.jpg out.png --quad "47.6,14.5 187.8,31.2 157.1,281.5 17.3,264" \
  --crop 0.03,0.02,0.94,0.96 --by-hue --tolerance 14 --erase 0,0,0.3,0.14 --erase 0,0.88,1,0.12
```
