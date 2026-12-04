// Local MCP server for running the Lotería admin workflow from Claude Code:
// create boards, upload a folder of labeled photos as cards, check progress,
// reorder. Runs on the admin's machine (so it can read local photo folders and
// shrink/convert them) and calls the deployed app's API with ADMIN_API_TOKEN.
//
// Env:
//   LOTERIA_ADMIN_TOKEN  must equal ADMIN_API_TOKEN on the target deployment
//   LOTERIA_API_URL      defaults to https://loteriagenerator.com
//
// Registered in .mcp.json; see mcp/loteria-admin/README.md.

import { readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { labelFromFilename, prepareImage } from './prepare-image';

const API_URL = (process.env.LOTERIA_API_URL || 'https://loteriagenerator.com').replace(/\/$/, '');
const TOKEN = process.env.LOTERIA_ADMIN_TOKEN;
const IMAGE_EXTS = new Set(['.heic', '.heif', '.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff']);

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!TOKEN) throw new Error('LOTERIA_ADMIN_TOKEN is not set for the loteria-admin MCP server');
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

const json = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});

type Card = {
  id: string;
  number: number;
  label: string;
  status: string;
  errorMessage: string | null;
};

const server = new McpServer({ name: 'loteria-admin', version: '0.1.0' });

server.registerTool(
  'list_boards',
  {
    title: 'List boards',
    description: `Boards owned by the admin account on ${API_URL}, newest first, with card counts.`,
    inputSchema: {},
  },
  async () => {
    const { boards } = await api<{ boards: Record<string, unknown>[] }>('GET', '/api/boards');
    return json(
      boards.map((b) => ({
        id: b.id,
        name: b.name,
        cardCount: b.cardCount,
        completedCardCount: b.completedCardCount,
        createdAt: b.createdAt,
        adminUrl: `${API_URL}/admin/boards/${b.id}`,
      }))
    );
  }
);

server.registerTool(
  'create_board',
  {
    title: 'Create board',
    description:
      'Creates a board on the admin account (admin boards start unlocked, 54 cards). photoMode "illustrated" runs AI illustration on each upload; "original" keeps the photos as-is.',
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
    return json({
      id: board.id,
      name: board.name,
      adminUrl: `${API_URL}/admin/boards/${board.id}`,
    });
  }
);

server.registerTool(
  'list_cards',
  {
    title: 'List cards',
    description:
      'Cards on a board in order, with status (processing / completed / error). Use to watch illustration progress after add_cards.',
    inputSchema: { boardId: z.string().uuid() },
  },
  async ({ boardId }) => {
    const { cards } = await api<{ cards: Card[] }>('GET', `/api/boards/${boardId}/cards`);
    const counts = cards.reduce<Record<string, number>>((acc, c) => {
      acc[c.status] = (acc[c.status] ?? 0) + 1;
      return acc;
    }, {});
    return json({
      counts,
      cards: cards.map(({ id, number, label, status, errorMessage }) => ({
        id,
        number,
        label,
        status,
        ...(errorMessage ? { errorMessage } : {}),
      })),
    });
  }
);

server.registerTool(
  'list_photo_folder',
  {
    title: 'Preview a photo folder',
    description:
      'Lists image files in a local folder with the label each would get (file name without extension). Files named "TODO(...)" get no label and are skipped by add_cards. Does not upload anything.',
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
      'Uploads local photos to a board, one card each, in the order given (that becomes the card order). HEIC is converted and large photos shrunk locally first. Label defaults to the file name; when a label is set the AI labeling step is skipped. On an "illustrated" board each card is illustrated in the background (10-50s each); poll list_cards.',
    inputSchema: {
      boardId: z.string().uuid(),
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
  'reorder_cards',
  {
    title: 'Reorder cards',
    description:
      "Sets a board's card order. cardIds must list every card on the board, in the new order.",
    inputSchema: { boardId: z.string().uuid(), cardIds: z.array(z.string().uuid()).min(1) },
  },
  async ({ boardId, cardIds }) =>
    json(await api('PUT', `/api/boards/${boardId}/cards/order`, { cardIds }))
);

server.connect(new StdioServerTransport()).catch((err) => {
  console.error(err);
  process.exit(1);
});
