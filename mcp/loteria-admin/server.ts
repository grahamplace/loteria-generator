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
import { extname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { IMAGE_CATEGORIES } from '../../lib/image-category';
import { borderStyles, cornerIcons, printFonts, themePresets } from '../../lib/themes/presets';
import { exportBoardPdf } from './export-pdf';
import { labelFromFilename, prepareImage } from './prepare-image';

const API_URL = (process.env.LOTERIA_API_URL || 'https://loteriagenerator.com').replace(/\/$/, '');
const TOKEN = process.env.LOTERIA_ADMIN_TOKEN;
const IMAGE_EXTS = new Set(['.heic', '.heif', '.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff']);
const DOWNLOAD_DIR = join(tmpdir(), 'loteria-admin');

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

const server = new McpServer({ name: 'loteria-admin', version: '0.2.0' });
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
    description: `Board settings, any owner (the admin Appearance panel). Only the fields passed change; styleOptions merge into the current style. Themes (presetId): ${themeIds}, or "custom". Fonts: ${printFonts.join(', ')}. Border styles: ${borderStyles.join(', ')}. Corner icons: ${cornerIcons.join(', ')}. Colors are six-digit hex like #c0392b. showTitle prints the board name on each tabla.`,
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
      'Renders and downloads a board PDF by driving the admin board page in headless Chromium (the PDFs are built in the browser). kind "set": the Loteria set (cards, tablas, caller sheet); boardCount = number of tablas. kind "preview": the preview boards PDF. Only completed cards are included. Takes ~30s to a few minutes. Returns the saved file path.',
    inputSchema: {
      boardId: id,
      kind: z.enum(['set', 'preview']).default('set'),
      boardCount: z.number().int().min(1).max(100).optional(),
      outDir: z.string().optional().describe('Defaults to ~/Downloads'),
    },
  },
  async ({ boardId, kind, boardCount, outDir }) =>
    json(
      await exportBoardPdf({
        apiUrl: API_URL,
        token: requireToken(),
        boardId,
        kind,
        boardCount,
        outDir: outDir ?? join(homedir(), 'Downloads'),
      })
    )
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

server.registerTool(
  'add_cards',
  {
    title: 'Upload photos as cards',
    description:
      'Uploads local photos to one of the admin\'s boards, one card each, in the order given (appended after existing cards). HEIC is converted and large photos shrunk locally first. Label defaults to the file name; a set label skips AI labeling. On an "illustrated" board each card is illustrated in the background (10-50s each); poll list_cards.',
    inputSchema: {
      boardId: id,
      cards: z
        .array(z.object({ path: z.string(), label: z.string().max(200).optional() }))
        .min(1)
        .max(54),
      keepOriginalPhoto: z
        .boolean()
        .default(false)
        .describe('Use the photo as the card face, no AI illustration.'),
    },
  },
  async ({ boardId, cards, keepOriginalPhoto }) => {
    const results: Record<string, unknown>[] = [];
    for (const { path, label: given } of cards) {
      const label = given?.trim() || labelFromFilename(path);
      if (!label) {
        results.push({ path, skipped: 'no label (TODO file); pass a label to upload it' });
        continue;
      }
      try {
        const { dataUrl, bytes } = await prepareImage(path);
        const { card } = await api<{ card: Card }>('POST', `/api/boards/${boardId}/cards`, {
          originalImageBase64: dataUrl,
          label,
          skipLabeling: true,
          skipIllustration: keepOriginalPhoto,
        });
        results.push({
          path,
          label,
          cardId: card.id,
          number: card.number,
          status: card.status,
          uploadedMb: +(bytes / 1e6).toFixed(2),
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
    description: `Re-runs AI illustration from the card's original photo, in the background (poll list_cards). promptOverlay adds instructions to the prompt (e.g. "keep the dog's red collar"). imageCategory forces how the photo is treated: ${IMAGE_CATEGORIES.join(', ')}, or "auto".`,
    inputSchema: {
      cardId: id,
      promptOverlay: z.string().max(2000).optional(),
      imageCategory: z.enum(['auto', ...IMAGE_CATEGORIES]).optional(),
    },
  },
  async ({ cardId, promptOverlay, imageCategory }) =>
    json(
      await api('POST', `/api/admin/cards/${cardId}/regenerate`, { promptOverlay, imageCategory })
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
      "Sets the crop rectangle (pixels in the original photo) for a card on one of the admin's boards. Download the original with download_card_image (width 4000) to pick coordinates. crop null clears it.",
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
      "Saves a card's illustration or original photo to a local file and returns the path, so it can be viewed. width resizes server-side (default 1200).",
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
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
    return json({ path });
  }
);

server.connect(new StdioServerTransport()).catch((err) => {
  console.error(err);
  process.exit(1);
});
