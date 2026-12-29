// Local MCP server for running the Lotería admin workflow from Claude Code:
// everything the /admin board and card pages do (create/rename/style boards,
// upload photos, rename/re-illustrate/recrop/delete cards, reorder, export the
// PDFs). Runs on the admin's machine so it can read local photo folders and
// render PDF exports in headless Chromium, and calls the deployed app with
// ADMIN_API_TOKEN.
//
// Env:
//   LOTERIA_ADMIN_TOKEN  must equal ADMIN_API_TOKEN on the target deployment
//   LOTERIA_API_URL      defaults to https://loteriagenerator.com
//
// See mcp/loteria-admin/README.md.

import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import sharp from 'sharp';
import { z } from 'zod';
import { IMAGE_CATEGORIES } from '../../lib/image-category';
import { borderStyles, cornerIcons, printFonts, themePresets } from '../../lib/themes/presets';
import { DEFAULT_CARDS } from '../../lib/default-cards';
import { buildContactSheet, type SheetTile } from './contact-sheet';
import { exportBoardPdf } from './export-pdf';
import { labelFromFilename, prepareImage, scaleCrop } from './prepare-image';

const API_URL = (process.env.LOTERIA_API_URL || 'https://loteriagenerator.com').replace(/\/$/, '');
const TOKEN = process.env.LOTERIA_ADMIN_TOKEN;
const IMAGE_EXTS = new Set(['.heic', '.heif', '.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff']);
const DOWNLOAD_DIR = join(tmpdir(), 'loteria-admin');
/** lib/generate-boards.ts: fewer completed cards than this exports a sample sheet instead of tablas. */
const MIN_CARDS_FOR_TABLAS = 16;

function requireToken(): string {
  if (!TOKEN) throw new Error('LOTERIA_ADMIN_TOKEN is not set for the loteria-admin MCP server');
  return TOKEN;
}

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${requireToken()}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    // Admin routes answer 404 to anyone who isn't the admin, so a bad token looks like "not found".
    const hint =
      res.status === 404 && path.startsWith('/api/admin') ? ' (or the token is wrong)' : '';
    throw new Error(`${method} ${path} -> ${res.status}${hint}: ${text.slice(0, 500)}`);
  }
  return res;
}

async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
  const text = await (await request(method, path, body)).text();
  return (text ? JSON.parse(text) : {}) as T;
}

const json = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});

const adminBoardUrl = (id: string) => `${API_URL}/admin/boards/${id}`;

type Card = {
  id: string;
  number: number;
  label: string;
  status: string;
  errorMessage: string | null;
  riddle: string | null;
  preserveOriginal?: boolean;
};

const summarizeCard = (c: Card) => ({
  id: c.id,
  number: c.number,
  label: c.label,
  status: c.status,
  ...(c.errorMessage ? { errorMessage: c.errorMessage } : {}),
  ...(c.riddle ? { riddle: c.riddle } : {}),
  ...(c.preserveOriginal ? { usesOriginalPhoto: true } : {}),
});

/** Card routes return the full row (blob URLs, crop data); keep tool output short. */
const cardResult = (res: { card?: Card } & Record<string, unknown>) =>
  json(res.card ? summarizeCard(res.card) : res);

const INSTRUCTIONS = `Operate the Lotería Generator admin panel (${API_URL}). The operator builds custom Lotería boards for Etsy customers on the admin account and delivers the exported PDF outside the app; customers never log in.

Typical order (one board, ~54 cards):
1. Prepare photos locally. iCloud Live Photos come as .HEIC + .MOV pairs: use the HEIC, ignore the .MOV. Name each file after its card label ("La Janet.heic"); mark unknowns "TODO(review) - …" so add_cards skips them. list_photo_folder previews the labels.
2. create_board (photoMode "illustrated" for AI illustrations, "original" to print photos as-is), then update_board for the theme and showTitle.
3. add_cards with the files in the customer's order. Labels come from file names. Pad a short set with add_default_cards if the customer wants classic cards.
4. wait_for_cards, then board_contact_sheet and look at it. For a bad illustration: regenerate_card with a promptOverlay describing the fix (mode "edit" to change a mostly-right drawing, default mode to redraw it from the photo; or imageCategory), use_original_photo, recrop_card, or replace_illustration. retry_failed_cards re-queues every errored card. Then wait_for_cards and review again.
   Screenshots (lock screens, Instagram, browser) often carry phone chrome: crop it away with a crop on add_cards, or recrop_card then regenerate_card.
5. Fix labels/riddles with update_cards, order with reorder_cards (every card id, new order).
6. export_pdf kind "preview" to check tablas, then kind "set" with the boardCount the customer bought (needs 16+ completed cards, otherwise a SAMPLE sheet is exported). Exports stay under 80MB (Etsy's digital-file cap).

Support: admin_overview lists open card errors on every board and recent signups. list_boards (scope "all", search by name or owner email) finds a customer's board; most card tools work on any owner's board, but add_cards, add_default_cards, recrop_card and delete_board only work on admin-owned boards.

Cost: each illustration is a paid image-model call (~15-80s). Don't regenerate in loops; review the contact sheet first. delete_card is permanent; delete_board is reversible with restore_board.`;

const server = new McpServer(
  { name: 'loteria-admin', version: '0.3.0' },
  { instructions: INSTRUCTIONS }
);
const id = z.string().uuid();

// ---------------------------------------------------------------- boards

server.registerTool(
  'list_boards',
  {
    title: 'List boards',
    description:
      'scope "all" (default): every board with cards across all users, like /admin/boards (owner email, card/export counts, deleted flag). scope "mine": boards owned by the admin account, including empty ones.',
    inputSchema: {
      scope: z.enum(['all', 'mine']).default('all'),
      search: z
        .string()
        .optional()
        .describe('Case-insensitive filter on board name or owner email'),
    },
  },
  async ({ scope, search }) => {
    const path = scope === 'all' ? '/api/admin/boards' : '/api/boards';
    const { boards } = await api<{ boards: Record<string, unknown>[] }>('GET', path);
    const q = search?.toLowerCase();
    return json(
      boards
        .filter(
          (b) =>
            !q ||
            String(b.name).toLowerCase().includes(q) ||
            String(b.ownerEmail ?? '')
              .toLowerCase()
              .includes(q)
        )
        .map((b) => ({
          id: b.id,
          name: b.name,
          ...(b.ownerEmail ? { ownerEmail: b.ownerEmail } : {}),
          cardCount: b.cardCount,
          ...(b.completedCardCount !== undefined
            ? { completedCardCount: b.completedCardCount }
            : {}),
          ...(b.exportCount !== undefined ? { exportCount: b.exportCount } : {}),
          ...(b.deleted ? { deleted: true } : {}),
          updatedAt: b.updatedAt,
          adminUrl: adminBoardUrl(String(b.id)),
        }))
    );
  }
);

server.registerTool(
  'get_board',
  {
    title: 'Get board',
    description:
      'One board (any owner): name, photo mode, style options, unlock state, generation usage.',
    inputSchema: { boardId: id },
  },
  async ({ boardId }) => {
    const { board } = await api<{ board: Record<string, unknown> }>(
      'GET',
      `/api/boards/${boardId}`
    );
    return json({ ...board, adminUrl: adminBoardUrl(boardId) });
  }
);

server.registerTool(
  'create_board',
  {
    title: 'Create board',
    description:
      'Creates a board on the admin account (admin boards start unlocked, 54 cards). photoMode "illustrated" runs AI illustration on each upload; "original" keeps photos as-is.',
    inputSchema: {
      name: z.string().min(1).max(200),
      photoMode: z.enum(['illustrated', 'original']).default('illustrated'),
    },
  },
  async ({ name, photoMode }) => {
    const { board } = await api<{ board: { id: string; name: string } }>('POST', '/api/boards', {
      name,
      photoMode,
    });
    return json({ id: board.id, name: board.name, adminUrl: adminBoardUrl(board.id) });
  }
);

const themeIds = themePresets.map((t) => t.id).join(', ');
server.registerTool(
  'update_board',
  {
    title: 'Rename / restyle board',
    description: `Board settings, any owner (the admin Appearance panel). Only the fields passed change; styleOptions merge into the current style. Themes (presetId): ${themeIds}, or "custom". Fonts: ${printFonts.join(', ')}. Border styles: ${borderStyles.join(', ')}. Corner icons: ${cornerIcons.join(', ')}. Colors are six-digit hex like #c0392b. showTitle prints the board name on each tabla. numberBadge false hides the circle behind card numbers; fadeEdges false fills each card with its art up to the border instead of fading it.`,
    inputSchema: {
      boardId: id,
      name: z.string().max(200).optional(),
      photoMode: z.enum(['illustrated', 'original']).optional(),
      styleOptions: z
        .object({
          presetId: z.string().optional(),
          font: z.string().optional(),
          borderStyle: z.string().optional(),
          cardBorderStyle: z.string().optional(),
          cornerIcon: z.string().optional(),
          showTitle: z.boolean().optional(),
          numberBadge: z.boolean().optional(),
          fadeEdges: z.boolean().optional(),
          backgroundColor: z.string().optional(),
          badgeColor: z.string().optional(),
          labelColor: z.string().optional(),
          numberColor: z.string().optional(),
          borderColor: z.string().optional(),
          cardColor: z.string().optional(),
          cardTextColor: z.string().optional(),
        })
        .optional(),
    },
  },
  async ({ boardId, ...settings }) => {
    const { board } = await api<{ board: Record<string, unknown> }>(
      'PATCH',
      `/api/admin/boards/${boardId}/settings`,
      settings
    );
    return json({
      id: board.id,
      name: board.name,
      photoMode: board.photoMode,
      styleOptions: board.styleOptions,
    });
  }
);

server.registerTool(
  'set_generation_limit',
  {
    title: 'Set AI generation limit',
    description: "Overrides a board's AI illustration budget; null returns it to the default.",
    inputSchema: { boardId: id, limit: z.number().int().min(0).max(10_000).nullable() },
  },
  async ({ boardId, limit }) =>
    json(await api('PATCH', `/api/admin/boards/${boardId}/generation-limit`, { limit }))
);

server.registerTool(
  'restore_board',
  {
    title: 'Restore deleted board',
    description: 'Undeletes a board its owner deleted.',
    inputSchema: { boardId: id },
  },
  async ({ boardId }) => json(await api('POST', `/api/admin/boards/${boardId}/restore`))
);

server.registerTool(
  'delete_board',
  {
    title: 'Delete board',
    description:
      "Soft-deletes one of the admin's boards (hidden, cards and images kept). Undo with restore_board.",
    inputSchema: { boardId: id },
  },
  async ({ boardId }) => json(await api('DELETE', `/api/boards/${boardId}`))
);

server.registerTool(
  'admin_overview',
  {
    title: 'Admin overview',
    description:
      'The /admin home as data: totals (users, boards, unlocked, cards, open errors), open card errors across all boards (newest first, with board and owner), and recent signups with their latest board. Start here to find work.',
    inputSchema: { errors: z.number().int().min(1).max(200).default(50) },
  },
  async ({ errors }) => json(await api('GET', `/api/admin/overview?errors=${errors}`))
);

server.registerTool(
  'retry_failed_cards',
  {
    title: 'Retry failed cards',
    description:
      'Re-queues every errored (and stuck >30 min processing) card on the board for illustration.',
    inputSchema: { boardId: id },
  },
  async ({ boardId }) => json(await api('POST', `/api/admin/boards/${boardId}/retry-failed`))
);

server.registerTool(
  'export_pdf',
  {
    title: 'Export PDF',
    description:
      'Renders and downloads a board PDF by driving the admin board page in headless Chromium (the PDFs are built in the browser). kind "set": the Loteria set (cards, tablas, caller sheet); boardCount = number of tablas. kind "preview": the preview boards PDF. Only completed cards are included, and a set needs at least 16 completed cards (one full tabla): with fewer it exports a single labeled SAMPLE sheet and ignores boardCount. Takes ~30s to a few minutes. Returns the saved file path and size.',
    inputSchema: {
      boardId: id,
      kind: z.enum(['set', 'preview']).default('set'),
      boardCount: z.number().int().min(1).max(100).optional(),
      outDir: z.string().optional().describe('Defaults to ~/Downloads'),
    },
  },
  async ({ boardId, kind, boardCount, outDir }) => {
    const result = await exportBoardPdf({
      apiUrl: API_URL,
      token: requireToken(),
      boardId,
      kind,
      boardCount,
      outDir: outDir ?? join(homedir(), 'Downloads'),
    });
    const { cards } = await api<{ cards: Card[] }>('GET', `/api/boards/${boardId}/cards`);
    const completed = cards.filter((c) => c.status === 'completed').length;
    return json({
      ...result,
      mb: +(statSync(result.path).size / 1e6).toFixed(1),
      completedCards: completed,
      ...(kind === 'set' && completed < MIN_CARDS_FOR_TABLAS
        ? {
            note: `Only ${completed} completed cards: exported a SAMPLE sheet, not ${boardCount ?? 'the requested'} tablas. Tablas need ${MIN_CARDS_FOR_TABLAS}+.`,
          }
        : {}),
    });
  }
);

// ---------------------------------------------------------------- cards

server.registerTool(
  'list_cards',
  {
    title: 'List cards',
    description:
      'Cards on a board (any owner) in order, with status counts (processing / completed / error). Poll after add_cards, regenerate_card or retry_failed_cards.',
    inputSchema: { boardId: id },
  },
  async ({ boardId }) => {
    const { cards } = await api<{ cards: Card[] }>('GET', `/api/boards/${boardId}/cards`);
    const counts = cards.reduce<Record<string, number>>((acc, c) => {
      acc[c.status] = (acc[c.status] ?? 0) + 1;
      return acc;
    }, {});
    return json({ counts, cards: cards.map(summarizeCard) });
  }
);

server.registerTool(
  'list_photo_folder',
  {
    title: 'Preview a photo folder',
    description:
      'Lists image files in a local folder with the label each would get (file name without extension). Files named "TODO(...)" get no label and are skipped by add_cards. Uploads nothing.',
    inputSchema: { folder: z.string() },
  },
  async ({ folder }) => {
    const files = readdirSync(folder)
      .filter((f) => IMAGE_EXTS.has(extname(f).toLowerCase()))
      .sort((a, b) => a.localeCompare(b));
    return json(
      files.map((f) => ({
        path: join(folder, f),
        label: labelFromFilename(f),
        mb: +(statSync(join(folder, f)).size / 1e6).toFixed(1),
      }))
    );
  }
);

const cropShape = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

server.registerTool(
  'add_cards',
  {
    title: 'Upload photos as cards',
    description:
      'Uploads local photos to one of the admin\'s boards, one card each, in the order given (appended after existing cards; a board holds 54). HEIC is converted and large photos shrunk locally first. Per card: label (defaults to the file name; a label skips AI labeling), aiLabel (let AI name it instead), keepOriginalPhoto (photo is the card face, no illustration), crop (in the source photo\'s pixels, as displayed). On an "illustrated" board each card is illustrated in the background (10-50s each); then call wait_for_cards.',
    inputSchema: {
      boardId: id,
      cards: z
        .array(
          z.object({
            path: z.string(),
            label: z.string().max(200).optional(),
            aiLabel: z.boolean().optional(),
            keepOriginalPhoto: z.boolean().optional(),
            crop: cropShape.optional(),
          })
        )
        .min(1)
        .max(54),
      keepOriginalPhoto: z
        .boolean()
        .default(false)
        .describe('Default for cards that do not set it.'),
    },
  },
  async ({ boardId, cards, keepOriginalPhoto }) => {
    const results: Record<string, unknown>[] = [];
    for (const card of cards) {
      const { path } = card;
      const label = card.aiLabel ? '' : card.label?.trim() || labelFromFilename(path);
      if (label === null) {
        results.push({
          path,
          skipped: 'no label (TODO file); pass a label or aiLabel to upload it',
        });
        continue;
      }
      try {
        const image = await prepareImage(path);
        const { card: created } = await api<{ card: Card }>(
          'POST',
          `/api/boards/${boardId}/cards`,
          {
            originalImageBase64: image.dataUrl,
            originalFilename: basename(path),
            label,
            skipLabeling: !card.aiLabel,
            skipIllustration: card.keepOriginalPhoto ?? keepOriginalPhoto,
            ...(card.crop ? { cropData: scaleCrop(card.crop, image) } : {}),
          }
        );
        results.push({
          path,
          label: label || '(AI)',
          cardId: created.id,
          number: created.number,
          status: created.status,
          uploadedMb: +(image.bytes / 1e6).toFixed(2),
        });
      } catch (err) {
        results.push({ path, label, error: (err as Error).message });
      }
    }
    const failed = results.filter((r) => r.error).length;
    return json({ uploaded: results.filter((r) => r.cardId).length, failed, results });
  }
);

server.registerTool(
  'list_default_cards',
  {
    title: 'List classic cards',
    description:
      'The built-in classic Lotería cards (El Gallo, La Dama, …) that can fill out a board with add_default_cards. Already illustrated; no AI cost.',
    inputSchema: { search: z.string().optional() },
  },
  async ({ search }) => {
    const q = search?.toLowerCase();
    return json(
      DEFAULT_CARDS.filter(
        (c) => !q || c.label.toLowerCase().includes(q) || c.labelEn.toLowerCase().includes(q)
      ).map((c) => ({ id: c.id, label: c.label, english: c.labelEn, number: c.traditionalNumber }))
    );
  }
);

server.registerTool(
  'add_default_cards',
  {
    title: 'Add classic cards',
    description:
      "Appends classic cards (ids from list_default_cards) to one of the admin's boards, in the order given. They arrive completed.",
    inputSchema: { boardId: id, defaultCardIds: z.array(z.string()).min(1).max(54) },
  },
  async ({ boardId, defaultCardIds }) => {
    const res = await api<{ cards?: Card[] }>('POST', `/api/boards/${boardId}/cards/defaults`, {
      defaultCardIds,
    });
    return json(res.cards ? { added: res.cards.map(summarizeCard) } : res);
  }
);

server.registerTool(
  'wait_for_cards',
  {
    title: 'Wait for cards to finish',
    description:
      'Polls a board every 10s until no card is processing (or the wait runs out), then returns status counts and any errored cards. Use after add_cards, regenerate_card or retry_failed_cards.',
    inputSchema: {
      boardId: id,
      maxWaitSeconds: z.number().int().min(10).max(1800).default(600),
    },
  },
  async ({ boardId, maxWaitSeconds }) => {
    const started = Date.now();
    for (;;) {
      const { cards } = await api<{ cards: Card[] }>('GET', `/api/boards/${boardId}/cards`);
      const counts = cards.reduce<Record<string, number>>((acc, c) => {
        acc[c.status] = (acc[c.status] ?? 0) + 1;
        return acc;
      }, {});
      const waited = Math.round((Date.now() - started) / 1000);
      const busy = (counts.processing ?? 0) + (counts.pending ?? 0);
      if (busy === 0 || waited >= maxWaitSeconds) {
        return json({
          done: busy === 0,
          waitedSeconds: waited,
          counts,
          errors: cards.filter((c) => c.status === 'error').map(summarizeCard),
        });
      }
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
);

server.registerTool(
  'board_contact_sheet',
  {
    title: 'Board contact sheet',
    description:
      'Renders every card on a board (any owner) into one JPEG grid, each tile captioned "#number label" with non-completed statuses flagged, and returns its path. Open it to review illustrations, labels and order in one look.',
    inputSchema: {
      boardId: id,
      columns: z.number().int().min(1).max(12).default(6),
      image: z.enum(['illustration', 'original']).default('illustration'),
    },
  },
  async ({ boardId, columns, image }) => {
    const { cards } = await api<{ cards: (Card & { illustrationUrl: string | null })[] }>(
      'GET',
      `/api/boards/${boardId}/cards`
    );
    const tiles: SheetTile[] = [];
    for (const c of cards) {
      let bytes: Buffer | null = null;
      try {
        if (image === 'illustration' && c.illustrationUrl?.startsWith('/')) {
          // Classic cards are public files, not behind the admin image proxy.
          bytes = Buffer.from(await (await fetch(`${API_URL}${c.illustrationUrl}`)).arrayBuffer());
        } else if (image === 'original' || c.illustrationUrl) {
          const res = await request('GET', `/api/admin/images/${c.id}/${image}?w=480`);
          bytes = Buffer.from(await res.arrayBuffer());
        }
      } catch {
        bytes = null;
      }
      tiles.push({ number: c.number, label: c.label, status: c.status, image: bytes });
    }
    if (tiles.length === 0) return json({ cards: 0 });
    mkdirSync(DOWNLOAD_DIR, { recursive: true });
    const path = join(DOWNLOAD_DIR, `${boardId}-${image}-sheet.jpg`);
    writeFileSync(path, await buildContactSheet(tiles, columns));
    return json({ path, cards: tiles.length });
  }
);

server.registerTool(
  'update_cards',
  {
    title: 'Rename cards / set riddles in bulk',
    description:
      'Sets labels and/or caller-sheet riddles on many cards (any owner) in one call. An empty riddle clears it.',
    inputSchema: {
      updates: z
        .array(
          z.object({
            cardId: id,
            label: z.string().trim().min(1).max(200).optional(),
            riddle: z.string().max(500).optional(),
          })
        )
        .min(1)
        .max(200),
    },
  },
  async ({ updates }) => {
    const results: Record<string, unknown>[] = [];
    for (const { cardId, label, riddle } of updates) {
      try {
        if (label !== undefined) await api('PUT', `/api/admin/cards/${cardId}/label`, { label });
        if (riddle !== undefined) await api('PUT', `/api/admin/cards/${cardId}/riddle`, { riddle });
        results.push({ cardId, ok: true });
      } catch (err) {
        results.push({ cardId, error: (err as Error).message });
      }
    }
    return json({ failed: results.filter((r) => r.error).length, results });
  }
);

server.registerTool(
  'rename_card',
  {
    title: 'Rename card',
    description: "Sets a card's label (any owner).",
    inputSchema: { cardId: id, label: z.string().trim().min(1).max(200) },
  },
  async ({ cardId, label }) =>
    cardResult(await api('PUT', `/api/admin/cards/${cardId}/label`, { label }))
);

server.registerTool(
  'set_riddle',
  {
    title: 'Set card riddle',
    description: 'Sets the caller-sheet riddle for a card; an empty string clears it.',
    inputSchema: { cardId: id, riddle: z.string().max(500) },
  },
  async ({ cardId, riddle }) =>
    cardResult(await api('PUT', `/api/admin/cards/${cardId}/riddle`, { riddle }))
);

server.registerTool(
  'regenerate_card',
  {
    title: 'Re-illustrate card',
    description: `Re-runs AI illustration in the background (poll list_cards). mode "regenerate" (default) redraws from the card's original photo; promptOverlay adds instructions to the prompt (e.g. "keep the dog's red collar") and imageCategory forces how the photo is treated: ${IMAGE_CATEGORIES.join(', ')}, or "auto". mode "edit" keeps the current illustration and applies only the change in promptOverlay (required; e.g. "make the background yellow"); use it when the drawing is mostly right.`,
    inputSchema: {
      cardId: id,
      promptOverlay: z.string().max(2000).optional(),
      imageCategory: z.enum(['auto', ...IMAGE_CATEGORIES]).optional(),
      mode: z.enum(['regenerate', 'edit']).optional(),
    },
  },
  async ({ cardId, promptOverlay, imageCategory, mode }) =>
    json(
      await api('POST', `/api/admin/cards/${cardId}/regenerate`, {
        promptOverlay,
        imageCategory,
        mode,
      })
    )
);

server.registerTool(
  'use_original_photo',
  {
    title: 'Use original photo',
    description: 'Makes the uploaded photo the card face instead of the illustration.',
    inputSchema: { cardId: id },
  },
  async ({ cardId }) => {
    const { card } = await api<{ card: Card }>('POST', `/api/admin/cards/${cardId}/use-original`);
    return json(summarizeCard(card));
  }
);

server.registerTool(
  'replace_illustration',
  {
    title: 'Replace illustration',
    description:
      "Uploads a local image file as the card's illustration (e.g. a hand-fixed version).",
    inputSchema: { cardId: id, path: z.string() },
  },
  async ({ cardId, path }) => {
    const { dataUrl } = await prepareImage(path);
    return cardResult(
      await api('PUT', `/api/admin/cards/${cardId}/illustration`, { illustrationBase64: dataUrl })
    );
  }
);

server.registerTool(
  'recrop_card',
  {
    title: 'Recrop card',
    description:
      "Sets the crop rectangle for a card on one of the admin's boards; crop null clears it. Coordinates are pixels of the stored original photo: get its size from download_card_image (type original, width 4000). Takes effect at once on cards printing the photo (keepOriginalPhoto / use_original_photo); on illustrated cards it applies on the next regenerate_card. Good for trimming phone-screenshot chrome (status bar, browser bars).",
    inputSchema: {
      boardId: id,
      cardId: id,
      crop: z
        .object({
          x: z.number().int().nonnegative(),
          y: z.number().int().nonnegative(),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        })
        .nullable(),
    },
  },
  async ({ boardId, cardId, crop }) => {
    const { card } = await api<{ card: Card }>('PATCH', `/api/boards/${boardId}/cards`, {
      cardId,
      cropData: crop,
    });
    return json(summarizeCard(card));
  }
);

server.registerTool(
  'dismiss_card_error',
  {
    title: 'Dismiss / undismiss card error',
    description: 'Hides (or re-shows) a card error in the admin error lists.',
    inputSchema: { cardId: id, dismissed: z.boolean().default(true) },
  },
  async ({ cardId, dismissed }) =>
    json(await api('PATCH', `/api/admin/cards/${cardId}/dismiss-error`, { dismissed }))
);

server.registerTool(
  'delete_card',
  {
    title: 'Delete card',
    description: 'Permanently deletes a card and renumbers the rest. Cannot be undone.',
    inputSchema: { cardId: id },
    annotations: { destructiveHint: true },
  },
  async ({ cardId }) => json(await api('DELETE', `/api/admin/cards/${cardId}`))
);

server.registerTool(
  'reorder_cards',
  {
    title: 'Reorder cards',
    description:
      "Sets a board's card order (any owner). cardIds must list every card, in the new order.",
    inputSchema: { boardId: id, cardIds: z.array(id).min(1).max(200) },
  },
  async ({ boardId, cardIds }) =>
    json(await api('PUT', `/api/admin/boards/${boardId}/cards/order`, { cardIds }))
);

server.registerTool(
  'download_card_image',
  {
    title: 'Download card image',
    description:
      "Saves a card's illustration or original photo to a local file and returns the path, so it can be viewed. width resizes server-side (default 1200; never enlarges, so 4000 returns the stored size). Returns path, width, height.",
    inputSchema: {
      cardId: id,
      type: z.enum(['illustration', 'original']).default('illustration'),
      width: z.number().int().min(64).max(4000).default(1200),
    },
  },
  async ({ cardId, type, width }) => {
    const res = await request('GET', `/api/admin/images/${cardId}/${type}?w=${width}`);
    const ext = (res.headers.get('content-type') ?? 'image/jpeg').split('/')[1].split(';')[0];
    mkdirSync(DOWNLOAD_DIR, { recursive: true });
    const path = join(DOWNLOAD_DIR, `${cardId}-${type}.${ext === 'jpeg' ? 'jpg' : ext}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    writeFileSync(path, bytes);
    const meta = await sharp(bytes).metadata();
    return json({ path, width: meta.width, height: meta.height });
  }
);

server.connect(new StdioServerTransport()).catch((err) => {
  console.error(err);
  process.exit(1);
});
