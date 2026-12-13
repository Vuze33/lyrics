const OWNER = 'Vuze33';
const REPO = 'lyrics';
const BRANCH = 'main';
const FILE_PATH = 'data/contains-lyrics.txt';
const RAW_URL = \`https://raw.githubusercontent.com/\${OWNER}/\${REPO}/\${BRANCH}/\${FILE_PATH}\`;
const API_URL = \`https://api.github.com/repos/\${OWNER}/\${REPO}/contents/\${FILE_PATH}\`;
const MAX_URL_LENGTH = 2048;
const MAX_QUERY_KEY_LENGTH = 512;
const MAX_RECORDS = 5000;
const WRITE_WINDOW_MS = 60_000;
const WRITE_LIMIT = 30;
const recentWrites = new Map();

function allowedOrigins(env) {
  return new Set(String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean));
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  return !!origin && allowedOrigins(env).has(origin);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = isAllowedOrigin(request, env);
  return {
    'Access-Control-Allow-Origin': allowed ? origin : (origin ? 'null' : '*'),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
    Vary: 'Origin'
  };
}

function json(request, env, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(request, env),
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

function validQueryKey(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim();
  if (!key || key.length > MAX_QUERY_KEY_LENGTH || /[\r\n\t]/.test(key)) return '';
  return key;
}

function recordKey(record) {
  return JSON.stringify([record.queryKey || '', record.url]);
}

function parseRecords(text) {
  const records = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = rawLine.indexOf('\t');
    if (separator < 0) {
      // Preserve older URL-only entries as unscoped records. They are not
      // automatically checked for any particular song or artist.
      const url = validImageUrl(line);
      if (url) {
        const record = { queryKey: '', url };
        records.set(recordKey(record), record);
      }
      continue;
    }
    const queryKey = validQueryKey(rawLine.slice(0, separator));
    const url = validImageUrl(rawLine.slice(separator + 1).trim());
    if (!queryKey || !url) continue;
    const record = { queryKey, url };
    records.set(recordKey(record), record);
  }
  return [...records.values()].sort((a, b) =>
    a.queryKey.localeCompare(b.queryKey) || a.url.localeCompare(b.url)
  );
}

function serializeRecords(records) {
  const lines = records.map(record =>
    record.queryKey ? \`\${record.queryKey}\t\${record.url}\` : record.url
  );
  return [
    '# Shared Contains records: normalized song + artist key, then an HTTPS image URL.',
    ...lines
  ].join('\n') + '\n';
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
  const response = await fetch(\`\${API_URL}?ref=\${encodeURIComponent(BRANCH)}\`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: \`Bearer \${token}\`,
      'X-GitHub-Api-Version': '2022-11-28'
    },
    cache: 'no-store'
  });

  if (response.status === 404) return { sha: null, records: [] };
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message || \`GitHub returned HTTP \${response.status}\`);
    error.status = response.status;
    throw error;
  }
  return {
    sha: payload.sha || null,
    records: parseRecords(decodeBase64Utf8(payload.content || ''))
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

async function updateRecords(token, action, queryKeyValue, values) {
  const queryKey = validQueryKey(queryKeyValue);
  if (!queryKey) throw new Error('A valid song-and-artist query key is required.');

  const requested = [...new Set(values.map(validImageUrl).filter(Boolean))]
    .map(url => ({ queryKey, url }));
  if (!requested.length) throw new Error('No valid HTTPS image URLs were supplied.');
  if (requested.length > MAX_RECORDS) throw new Error(\`A single update cannot contain more than \${MAX_RECORDS} records.\`);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await readGitHubFile(token);
    const next = new Map(current.records.map(record => [recordKey(record), record]));

    for (const record of requested) {
      const key = recordKey(record);
      if (action === 'remove') next.delete(key);
      else next.set(key, record);
    }

    const records = [...next.values()].sort((a, b) =>
      a.queryKey.localeCompare(b.queryKey) || a.url.localeCompare(b.url)
    );
    if (records.length > MAX_RECORDS) throw new Error(\`The shared file is limited to \${MAX_RECORDS} records.\`);
    if (records.length === current.records.length &&
        records.every((record, index) => recordKey(record) === recordKey(current.records[index]))) {
      return records;
    }

    const body = {
      message: \`Update shared Contains records (\${action})\`,
      content: encodeBase64Utf8(serializeRecords(records)),
      branch: BRANCH
    };
    if (current.sha) body.sha = current.sha;

    const response = await fetch(API_URL, {
      method: 'PUT',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: \`Bearer \${token}\`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok) return records;
    if (response.status === 409 || response.status === 422) continue;
    const error = new Error(payload.message || \`GitHub returned HTTP \${response.status}\`);
    error.status = response.status;
    throw error;
  }
  throw new Error('The shared file changed repeatedly. Please try again.');
}

async function getRecords() {
  const response = await fetch(\`\${RAW_URL}?v=\${Date.now()}\`, {
    headers: { Accept: 'text/plain' },
    cf: { cacheTtl: 0, cacheEverything: false }
  });
  if (!response.ok) throw new Error(\`Could not read the shared GitHub file (HTTP \${response.status}).\`);
  return parseRecords(await response.text());
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/links') return json(request, env, { error: 'Not found' }, 404);

    if (request.method === 'OPTIONS') {
      if (!isAllowedOrigin(request, env)) return json(request, env, { error: 'Origin not allowed' }, 403);
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (request.method === 'GET') {
      const origin = request.headers.get('Origin');
      if (origin && !isAllowedOrigin(request, env)) return json(request, env, { error: 'Origin not allowed' }, 403);
      try {
        const records = await getRecords();
        return json(request, env, { ok: true, records, count: records.length });
      } catch (error) {
        return json(request, env, { ok: false, error: error.message || 'Unable to read shared records.' }, 502);
      }
    }

    if (request.method !== 'POST') return json(request, env, { error: 'Method not allowed' }, 405);
    if (!isAllowedOrigin(request, env)) return json(request, env, { error: 'Origin not allowed' }, 403);
    if (!rateLimit(request)) return json(request, env, { error: 'Too many updates. Please wait a minute and try again.' }, 429);
    if (!env.GITHUB_TOKEN) return json(request, env, { error: 'The Worker owner has not configured the GitHub write secret yet.' }, 503);

    const contentLength = Number(request.headers.get('Content-Length') || 0);
    if (contentLength > 32_768) return json(request, env, { error: 'Request body is too large.' }, 413);

    try {
      const body = await request.json();
      const action = body?.action;
      if (!['add', 'remove'].includes(action)) return json(request, env, { error: 'Action must be add or remove.' }, 400);
      const urls = Array.isArray(body?.urls) ? body.urls : [body?.url];
      const records = await updateRecords(env.GITHUB_TOKEN, action, body?.queryKey, urls);
      return json(request, env, { ok: true, records, count: records.length });
    } catch (error) {
      const status = error.status === 403 ? 502 : error.status === 429 ? 429 : 400;
      return json(request, env, { ok: false, error: error.message || 'Unable to update shared records.' }, status);
    }
  }
};