# loteria-admin MCP server

Lets Claude Code do what the `/admin` board and card pages do, on the deployed
app, without a browser: create, rename and restyle boards, upload a local
folder of labeled photos as cards, rename / re-illustrate / recrop / delete
cards, reorder, and export the PDFs.

It runs locally (stdio) so it can read photo folders and convert/shrink them
before upload: HEIC → JPEG via `sips`, EXIF-rotated, ≤3000px, under the 3MB
upload cap. It calls the app's normal API (`/api/boards…`) with
`Authorization: Bearer $LOTERIA_ADMIN_TOKEN`, which the app accepts as the
admin account when it matches `ADMIN_API_TOKEN` (`lib/admin-token.ts`, used by
`getRequestSession()` for `/api/boards…` and `getAdminSession()` for `/api/admin…`
and `/admin` pages).

PDF exports are rendered in the browser (canvas + jsPDF), so `export_pdf`
opens the admin board page in headless Chromium (Playwright, already a dev
dependency) with the token added to same-origin requests only, clicks the
export button, and saves the download.

## Setup (once)

1. Make a token and give it to production:

   ```bash
   TOKEN=$(openssl rand -hex 32)
   printf %s "$TOKEN" | vercel env add ADMIN_API_TOKEN production
   ```

   Redeploy (or merge this PR) so the running build picks it up. Token auth
   stays off on any deployment without `ADMIN_API_TOKEN` (or with one shorter
   than 32 characters).

2. Register the server with Claude Code, local scope (stored in your
   `~/.claude.json`, not committed):

   ```bash
   claude mcp add loteria-admin --scope local \
     -e LOTERIA_ADMIN_TOKEN="$TOKEN" \
     -- pnpm --silent --dir "$(git rev-parse --show-toplevel)" mcp:admin
   ```

   `LOTERIA_API_URL` defaults to `https://loteriagenerator.com`. Add
   `-e LOTERIA_API_URL=http://localhost:3006` to point at `pnpm dev` (then set
   `ADMIN_API_TOKEN` in that server's env too).

3. Restart Claude Code and run `/mcp` to confirm `loteria-admin` is connected.

## Tools

Boards (any owner unless noted):

- `list_boards` — all boards with cards, like `/admin/boards` (`scope: "mine"` for the admin's own, incl. empty); `search` by name or owner email
- `get_board` — settings, style, unlock and generation usage
- `create_board` — on the admin account; starts unlocked
- `update_board` — rename, photo mode, theme / font / borders / colors / show title (merges into current style)
- `set_generation_limit`, `restore_board`, `retry_failed_cards`
- `export_pdf` — `kind: "set"` (with `boardCount` tablas) or `"preview"`; saves to `~/Downloads` by default

Cards:

- `list_cards` — order, status counts, errors, riddles; poll after uploads or regenerations
- `list_photo_folder` — preview labels from file names (`TODO(...)` files get none); uploads nothing
- `add_cards` — upload `[{path, label?}]` in order to an admin-owned board
- `rename_card`, `set_riddle`
- `regenerate_card` — optional `promptOverlay` and `imageCategory`
- `use_original_photo`, `replace_illustration` (local file), `recrop_card` (admin-owned boards)
- `dismiss_card_error`, `delete_card`, `reorder_cards`
- `download_card_image` — illustration or original to a local file, to look at

Not covered: the user list and email campaigns (`/admin/users`) and metrics.

## Rotating the token

`vercel env rm ADMIN_API_TOKEN production`, add a new one, redeploy, then
`claude mcp remove loteria-admin` and re-add with the new value.
