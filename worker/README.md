# Shared Contains API

This Cloudflare Worker lets the GitHub Pages site share booklet marks across devices.

- `GET /links` returns the shared records.
- `POST /links` adds or removes one record using `{ "action": "add" | "remove", "queryKey": "...", "url": "https://..." }`.
- Every mark is scoped to the normalized song-and-artist search key and its image URL. An image marked for one song will not be checked for another song.
- The GitHub credential exists only as the Worker secret `GITHUB_TOKEN`; it is never sent to the website.
- The Worker accepts writes only from the allowed site origin and applies a basic per-IP write limit.

## Free plan

The Worker uses the standard Workers runtime and GitHub's public Contents API. It does not require KV, D1, Durable Objects, a paid add-on, or a separate server.

Cloudflare's Free plan currently includes 100,000 Worker requests per day and 10 ms CPU time per invocation. This API makes only a small number of requests to GitHub per read or write and is suitable for a small shared bookmark list.

## One-time setup

1. In `wrangler.toml`, make sure `ALLOWED_ORIGINS` contains the exact origin of the GitHub Pages site (origin only, without `/lyrics/`). The default is `https://vuze33.github.io`. For a custom Pages domain, replace it with that domain.
2. Create a GitHub fine-grained personal access token restricted to the `Vuze33/lyrics` repository, with **Contents: Read and write** permission.
3. From this directory, authenticate and deploy:

```sh
npx wrangler login
npx wrangler deploy
npx wrangler secret put GITHUB_TOKEN
```

Paste the token when Wrangler prompts for it. Do not put the token in the repository or website source.

After deployment, Cloudflare displays a Worker URL similar to:

```
https://lyrics-contains-api.<your-account-subdomain>.workers.dev
```

Set `CONTAINS_API_URL` in `js/core.js` to that URL plus `/links`, for example:

```js
const CONTAINS_API_URL = 'https://lyrics-contains-api.<your-account-subdomain>.workers.dev/links';
```

Then bump every asset cache version in `index.html` to the same new value and push the website update. Until the Worker URL is configured, the site continues using browser-local marks.
