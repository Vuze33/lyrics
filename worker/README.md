# Lyrics shared Contains links API

This Cloudflare Worker exposes the API for the shared `data/contains-lyrics.txt` file in `Vuze33/lyrics`.

- `GET /links` reads the public text file.
- `POST /links` accepts `{ "action": "add" | "remove", "url": "https://..." }` or a `urls` array.
- The public website never receives a GitHub credential. The repository write token exists only as the Worker secret `GITHUB_TOKEN`.
- Writes use the GitHub Contents API and retry conflicting updates.
- Only HTTPS URLs are accepted; the Worker applies a basic per-IP write limit.

## Deploy

From the repository root, enter the `worker` directory. On the first setup, authenticate Wrangler with your Cloudflare account:

```sh
cd worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put GITHUB_TOKEN
```

Create a fine-grained GitHub token for only `Vuze33/lyrics` with **Contents: Read and write** and store it as the Worker secret. Never put it in the website source or in a committed file.

After deployment, set `CONTAINS_API_URL` in `js/core.js` to the Worker URL plus `/links`, then bump all asset versions in `index.html` together.
