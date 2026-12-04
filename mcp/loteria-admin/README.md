# loteria-admin MCP server

Lets Claude Code build a board on the deployed app without a browser: create a
board, upload a local folder of labeled photos as cards, watch illustration
progress, reorder.

It runs locally (stdio) so it can read photo folders and convert/shrink them
before upload: HEIC → JPEG via `sips`, EXIF-rotated, ≤3000px, under the 3MB
upload cap. It calls the app's normal API (`/api/boards…`) with
`Authorization: Bearer $LOTERIA_ADMIN_TOKEN`, which the app accepts as the
admin account when it matches `ADMIN_API_TOKEN` (`lib/api-session.ts`).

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

| Tool                | Does                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `list_boards`       | Admin's boards with card counts and admin URLs                                                      |
| `create_board`      | New board (`illustrated` or `original` photo mode); admin boards start unlocked                     |
| `list_photo_folder` | Files in a local folder and the label each gets (file name). `TODO(...)` files get none. No upload. |
| `add_cards`         | Uploads `[{path, label?}]` in order; label defaults to file name and skips AI labeling              |
| `list_cards`        | Cards in order with status counts; poll after `add_cards` (illustration takes 10–50s per card)      |
| `reorder_cards`     | Sets the full card order                                                                            |

## Rotating the token

`vercel env rm ADMIN_API_TOKEN production`, add a new one, redeploy, then
`claude mcp remove loteria-admin` and re-add with the new value.
