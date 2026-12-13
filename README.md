# Lyrics

A browser-based tool for finding song lyrics, comparing versions, and discovering album editions and booklet scans.

**Live demo:** https://vuze33.github.io/lyrics/

## Features

- Search by track, artist, and lyric language.
- Find lyrics from lyric databases, regional sources, and public video search results.
- Inspect related releases, album editions, and available booklet or lyric-card images.
- Compare two lyric texts, including line breaks, punctuation, and repeated lines.
- Save and export marked booklet scans in the browser.

## External services

Searches may contact LRCLIB, Genius, Letras.com, Musica.com, Letras.mus.br, HindiTracks, Genie, Bugs, Paroles.net, CifraClub, MusicBrainz, Cover Art Archive, SecondHandSongs, Dcard, and Irama Nusantara. Video discovery uses public Invidious and Piped instances. Some fallback lookups use Google or Bing indexed results and public reader/CORS proxy services.

Availability and results depend on those external services. Public instances and proxy endpoints can change or become unavailable.

## Privacy

This is a static browser application; it does not have its own application server or account system. Track and artist queries are sent from your browser to the external services used for a search. When a fallback proxy is used, the proxy also receives the requested URL. Do not search for sensitive private information.

Language preference and saved marks are stored in browser storage. MusicBrainz responses are cached in session storage where available. Clearing site data removes these local preferences and saved marks.

## Run locally

No build step is required. Serve the repository root over HTTP, for example:

\`\`\`bash
python3 -m http.server 8000
\`\`\`

Then open http://localhost:8000 in your browser.

## Development checks

Install the development tools and run the regression suite:

```bash
npm install
npm test
npm run lint
npm run format
```

The project is served as static files; these tools are only used for local development and tests.

## License

MIT. See [LICENSE](LICENSE).
