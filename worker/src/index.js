const OWNER = 'Vuze33';
const REPO = 'lyrics';
const BRANCH = 'main';
const FILE_PATH = 'data/contains-lyrics.txt';
const RAW_URL = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${FILE_PATH}`;
const API_URL = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${FILE_PATH}`;
const MAX_URL_LENGTH = 2048;
const MAX_LINKS = 5000;
const WRITE_WINDOW_MS = 60_000;
const WRITE_LIMIT = 30;
const recentWrites = new Map();

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
    Vary: 'Origin'
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(),
      'Content-Type': 'application/json; charset=utf-8'
    }
  });
}

function validImageUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return '';
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

function parseLinks(text) {
  return [...new Set(String(text || '')
    .split(/\r?\n/)
    .map(line => validImageUrl(line.trim()))
    .filter(Boolean))].sort();
}

function decodeBase64Utf8(value) {
  const binary = atob(String(value || '').replace(/\s/g, ''));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

async function readGitHubFile(token) {
  const response = await fetch(`${API_URL}?ref=${encodeURIComponent(BRANCH)}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28'
    },
    cache: 'no-store'
  });

  if (response.status === 404) return { sha: null, links: [] };
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message || `GitHub returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return {
    sha: payload.sha || null,
    links: parseLinks(decodeBase64Utf8(payload.content || ''))
  };
}

function rateLimit(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Date.now();
  const previous = recentWrites.get(ip) || { start: now, count: 0 };
  if (now - previous.start >= WRITE_WINDOW_MS) {
    previous.start = now;
    previous.count = 0;
  }
  previous.count += 1;
  recentWrites.set(ip, previous);
  for (const [key, value] of recentWrites) {
    if (now - value.start > WRITE_WINDOW_MS * 2) recentWrites.delete(key);
  }
  return previous.count <= WRITE_LIMIT;
}

async function updateLinks(token, action, values) {
  const requested = [...new Set(values.map(validImageUrl).filter(Boolean))];
  if (!requested.length) throw new Error('No valid HTTPS image URLs were supplied.');
  if (requested.length > MAX_LINKS) throw new Error(`A single update cannot contain more than ${MAX_LINKS} links.`);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await readGitHubFile(token);
    const next = new Set(current.links);
    for (const url of requested) {
      if (action === 'remove') next.delete(url);
      else next.add(url);
    }
    const links = [...next].sort();
    if (links.length > MAX_LINKS) throw new Error(`The shared link file is limited to ${MAX_LINKS} links.`);
    if (links.length === current.links.length && links.every((url, index) => url === current.links[index])) {
      return links;
    }

    const text = links.length ? `${links.join('\n')}\n` : '';
    const body = {
      message: `Update shared Contains lyrics links (${action})`,
      content: encodeBase64Utf8(text),
      branch: BRANCH
    };
    if (current.sha) body.sha = current.sha;

    const response = await fetch(API_URL, {
      method: 'PUT',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok) return links;
    if (response.status === 409 || response.status === 422) continue;
    const error = new Error(payload.message || `GitHub returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  throw new Error('The shared file changed repeatedly. Please try again.');
}

async function getLinks() {
  const response = await fetch(`${RAW_URL}?v=${Date.now()}`, {
    headers: { Accept: 'text/plain' },
    cf: { cacheTtl: 0, cacheEverything: false }
  });
  if (!response.ok) throw new Error(`Could not read the shared GitHub file (HTTP ${response.status}).`);
  return parseLinks(await response.text());
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/links') return json({ error: 'Not found' }, 404);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders() });

    if (request.method === 'GET') {
      try {
        const links = await getLinks();
        return json({ ok: true, urls: links, count: links.length });
      } catch (error) {
        return json({ ok: false, error: error.message || 'Unable to read shared links.' }, 502);
      }
    }

    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    if (!rateLimit(request)) return json({ error: 'Too many updates. Please wait a minute and try again.' }, 429);
    if (!env.GITHUB_TOKEN) return json({ error: 'The Worker owner has not configured the GitHub write secret yet.' }, 503);

    const contentLength = Number(request.headers.get('Content-Length') || 0);
    if (contentLength > 32_768) return json({ error: 'Request body is too large.' }, 413);

    try {
      const body = await request.json();
      const action = body?.action;
      if (!['add', 'remove'].includes(action)) return json({ error: 'Action must be add or remove.' }, 400);
      const urls = Array.isArray(body?.urls) ? body.urls : [body?.url];
      const links = await updateLinks(env.GITHUB_TOKEN, action, urls);
      return json({ ok: true, urls: links, count: links.length });
    } catch (error) {
      return json({ ok: false, error: error.message || 'Unable to update shared links.' }, error.status === 403 ? 502 : 400);
    }
  }
};
