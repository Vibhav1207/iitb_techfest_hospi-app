/**
 * Hosted (Cloudflare Workers) version of the pass API.
 *
 * Same endpoints as server/index.js, with D1 for group state so the Android app can use one fixed
 * public address instead of asking every guest for a server URL.
 */
import qrcode from 'qrcode-generator';

const DEFAULT_SHEET_ID = '1yi595VqgXY20ubeW017m1OqWFzXmPeZSmO3cfLfOBFE';
const SHEET_GID = '0';
const QR_COLUMN = 'L';
const CACHE_MS = 15_000;
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;

/* --------------------------------- utils ---------------------------------- */

const encoder = new TextEncoder();

const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const normEmail = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();

function b64urlFromBytes(bytes) {
  let str = '';
  for (const byte of bytes) str += String.fromCharCode(byte);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlFromText(text) {
  return b64urlFromBytes(encoder.encode(text));
}

function bytesFromB64url(value) {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function base64ToBytes(value) {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function secret(env) {
  return env.SESSION_SECRET || 'dev-only-session-secret';
}

async function hmac(data, env) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret(env)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)));
}

async function signToken(email, env) {
  const body = b64urlFromText(JSON.stringify({ email, iat: Date.now() }));
  return `${body}.${b64urlFromBytes(await hmac(body, env))}`;
}

async function readToken(token, env) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = b64urlFromBytes(await hmac(body, env));
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i += 1) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(bytesFromB64url(body)));
    if (!payload.email || Date.now() - payload.iat > SESSION_TTL) return null;
    return payload;
  } catch {
    return null;
  }
}

function corsHeaders(request) {
  return {
    'access-control-allow-origin': request.headers.get('origin') || '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    vary: 'Origin'
  };
}

function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...corsHeaders(request)
    }
  });
}

/* --------------------------------- sheets --------------------------------- */

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function toRows(matrix) {
  if (!matrix.length) return [];
  const header = matrix[0].map((h) => norm(h).toLowerCase());
  const at = (...names) => {
    for (const name of names) {
      const index = header.indexOf(name);
      if (index !== -1) return index;
    }
    return -1;
  };
  const idx = {
    paymentId: at('payment id', 'paymentid', 'payment_id'),
    name: at('name'),
    email: at('email'),
    team: at('team name', 'team'),
    phone: at('phone'),
    males: at('total males', 'males'),
    females: at('total females', 'females'),
    ticket: at('ticket type'),
    amount: at('amount'),
    status: at('status'),
    registeredAt: at('registered at'),
    qr: at('qr generated')
  };

  const rows = [];
  matrix.slice(1).forEach((cells, i) => {
    const cell = (key) => (idx[key] === -1 ? '' : cells[idx[key]]);
    const paymentId = norm(cell('paymentId'));
    if (!paymentId) return;
    const males = Number(norm(cell('males'))) || 0;
    const females = Number(norm(cell('females'))) || 0;
    rows.push({
      rowNumber: i + 2,
      paymentId,
      name: norm(cell('name')),
      email: normEmail(cell('email')),
      team: norm(cell('team')),
      phone: norm(cell('phone')),
      males,
      females,
      partySize: Math.max(1, males + females),
      ticket: norm(cell('ticket')),
      amount: norm(cell('amount')),
      status: norm(cell('status')),
      registeredAt: norm(cell('registeredAt')),
      qrGenerated: norm(cell('qr')).toLowerCase() === 'yes'
    });
  });
  return rows;
}

let rowsCache = { at: 0, rows: [] };

async function getRows(env) {
  if (rowsCache.rows.length && Date.now() - rowsCache.at < CACHE_MS) return rowsCache.rows;
  const id = env.SHEET_ID || DEFAULT_SHEET_ID;
  const url = `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${SHEET_GID}`;
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; TechFestPass/1.0)' }
  });
  if (!res.ok) throw new Error(`Sheet export failed (${res.status})`);
  const rows = toRows(parseCsv(await res.text()));
  rowsCache = { at: Date.now(), rows };
  return rows;
}

let tokenCache = { value: null, exp: 0 };

async function googleToken(env) {
  const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  if (tokenCache.value && Date.now() < tokenCache.exp - 60_000) return tokenCache.value;

  const creds = JSON.parse(raw);
  const pem = String(creds.private_key || '')
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
  if (!pem) return null;

  const key = await crypto.subtle.importKey(
    'pkcs8',
    base64ToBytes(pem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64urlFromText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64urlFromText(
    JSON.stringify({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    })
  )}`;
  const signature = b64urlFromBytes(
    new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned)))
  );

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`
    })
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Google auth failed (${res.status}): ${text.slice(0, 160)}`);
  const data = JSON.parse(text);
  tokenCache = { value: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return tokenCache.value;
}

export async function sheetWriteEnabled(env) {
  try {
    return Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  } catch {
    return false;
  }
}

/** Mark "QR Generated" = Yes, locating the row by payment id (not by CSV position). */
async function markQrGenerated(env, paymentId) {
  const token = await googleToken(env);
  if (!token) throw new Error('no service account configured');
  const id = env.SHEET_ID || DEFAULT_SHEET_ID;

  const look = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(
      'A1:A5000'
    )}?majorDimension=ROWS`,
    { headers: { authorization: `Bearer ${token}` } }
  );
  if (!look.ok) throw new Error(`Sheets lookup failed (${look.status})`);
  const values = (await look.json()).values || [];
  const index = values.findIndex((row) => norm(row[0]) === paymentId);
  if (index === -1) throw new Error('row not found for this payment id');

  const range = `${QR_COLUMN}${index + 1}`;
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(
      range
    )}?valueInputOption=RAW`,
    {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ range, majorDimension: 'ROWS', values: [['Yes']] })
    }
  );
  if (!res.ok) throw new Error(`Sheets update failed (${res.status}): ${(await res.text()).slice(0, 160)}`);
  rowsCache.rows.forEach((row) => {
    if (row.paymentId === paymentId) row.qrGenerated = true;
  });
  return true;
}

/* ---------------------------------- qr ------------------------------------ */

const qrCache = new Map();

function qrDataUrl(payload) {
  if (!qrCache.has(payload)) {
    const qr = qrcode(0, 'M');
    qr.addData(payload);
    qr.make();
    const svg = qr.createSvgTag({ cellSize: 6, margin: 8, scalable: true });
    qrCache.set(payload, `data:image/svg+xml;base64,${btoa(svg)}`);
  }
  return qrCache.get(payload);
}

/* --------------------------------- db ------------------------------------- */

let schemaReady = null;

function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS groups (code TEXT PRIMARY KEY, created_at TEXT NOT NULL)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS group_members (code TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL, guest INTEGER NOT NULL DEFAULT 0, joined_at TEXT NOT NULL, PRIMARY KEY (code, email))'
      ),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS qr_marks (payment_id TEXT PRIMARY KEY, at TEXT NOT NULL)')
    ]).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function isMarked(env, paymentId) {
  const row = await env.DB.prepare('SELECT 1 AS ok FROM qr_marks WHERE payment_id = ?')
    .bind(paymentId)
    .first();
  return Boolean(row);
}

async function membersOf(env, code) {
  const { results } = await env.DB.prepare(
    'SELECT name, email, guest, joined_at FROM group_members WHERE code = ? ORDER BY joined_at'
  )
    .bind(code)
    .all();
  return (results || []).map((m) => ({
    name: m.name,
    email: m.email,
    guest: Boolean(m.guest),
    joinedAt: m.joined_at
  }));
}

async function groupView(env, row) {
  const members = await membersOf(env, row.paymentId);
  const qrGenerated = row.qrGenerated || (await isMarked(env, row.paymentId));
  return {
    code: row.paymentId,
    team: row.team || '',
    leader: row.name,
    leaderEmail: row.email,
    capacity: row.partySize,
    seatsLeft: Math.max(0, row.partySize - 1 - members.length),
    members,
    qrGenerated,
    qr: qrGenerated ? qrDataUrl(row.paymentId) : null
  };
}

function normalizeCode(raw) {
  const text = String(raw || '').trim().replace(/\s+/g, '');
  const match = text.match(/pay[_-][a-z0-9_-]+/i);
  if (match) return match[0].toLowerCase();
  const trailing = text.split('/').filter(Boolean).pop() || '';
  return trailing.toLowerCase();
}

/* --------------------------------- api ------------------------------------ */

async function api(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });

  const payload = await readToken(
    String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''),
    env
  );

  if (path === '/api/health') {
    const rows = await getRows(env);
    return json(request, {
      ok: true,
      rows: rows.length,
      sheetWriteEnabled: await sheetWriteEnabled(env)
    });
  }

  if (path === '/api/login' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').replace(/\s+/g, '').toLowerCase();
    if (!email) return json(request, { error: 'Enter the email you booked with.' }, 400);
    const rows = await getRows(env);
    const row = rows.find((r) => r.email === email);
    if (!row) return json(request, { error: 'That email is not on the TechFest guest list.' }, 404);
    return json(request, { token: await signToken(email, env), name: row.name });
  }

  if (path === '/api/me' && method === 'GET') {
    if (!payload) return json(request, { error: 'Session expired. Please sign in again.' }, 401);
    const rows = await getRows(env);
    const row = rows.find((r) => r.email === payload.email);
    if (!row) return json(request, { error: 'This email is no longer on the guest list.' }, 404);

    const qrGenerated = row.qrGenerated || (await isMarked(env, row.paymentId));
    const leaderGroup = await groupView(env, row);

    const joinedRow = await env.DB.prepare(
      'SELECT code FROM group_members WHERE email = ? LIMIT 1'
    )
      .bind(row.email)
      .first();

    let membership = null;
    if (joinedRow?.code) {
      const leaderRow = rows.find((r) => r.paymentId === joinedRow.code);
      if (leaderRow) {
        const view = await groupView(env, leaderRow);
        const mine = view.members.find((m) => m.email === row.email);
        membership = { ...view, joinedAt: mine?.joinedAt || null };
      }
    }

    return json(request, {
      user: {
        name: row.name,
        email: row.email,
        team: row.team,
        phone: row.phone,
        ticket: row.ticket,
        amount: row.amount,
        status: row.status,
        registeredAt: row.registeredAt,
        paymentId: row.paymentId,
        partySize: row.partySize,
        males: row.males,
        females: row.females
      },
      pass: {
        generated: qrGenerated,
        payload: row.paymentId,
        svg: membership ? null : qrGenerated ? qrDataUrl(row.paymentId) : null,
        source: row.qrGenerated ? 'sheet' : qrGenerated ? 'local' : null,
        locked: Boolean(membership),
        lockedTo: membership ? { code: membership.code, leader: membership.leader } : null
      },
      leaderGroup,
      membership,
      sheetWriteEnabled: await sheetWriteEnabled(env)
    });
  }

  if (path === '/api/pass/generate' && method === 'POST') {
    if (!payload) return json(request, { error: 'Session expired. Please sign in again.' }, 401);
    const rows = await getRows(env);
    const row = rows.find((r) => r.email === payload.email);
    if (!row) return json(request, { error: 'This email is no longer on the guest list.' }, 404);

    const joined = await env.DB.prepare('SELECT code FROM group_members WHERE email = ? LIMIT 1')
      .bind(row.email)
      .first();
    if (joined?.code) {
      const leaderRow = rows.find((r) => r.paymentId === joined.code);
      return json(
        request,
        {
          error: `Your own QR is locked — you are entering with ${
            leaderRow?.name || 'your group leader'
          }'s group QR.`
        },
        409
      );
    }

    let warning = null;
    let synced = row.qrGenerated;
    if (!row.qrGenerated) {
      await env.DB.prepare('INSERT OR REPLACE INTO qr_marks (payment_id, at) VALUES (?, ?)')
        .bind(row.paymentId, new Date().toISOString())
        .run();
      if (await sheetWriteEnabled(env)) {
        try {
          await markQrGenerated(env, row.paymentId);
          synced = true;
        } catch (err) {
          warning = `Saved on this server, but the Google Sheet could not be updated: ${err.message}`;
        }
      } else {
        warning =
          'Saved on this server only. Add the Google service account to write "QR Generated = Yes" into the sheet.';
      }
    }

    return json(request, {
      generated: true,
      synced,
      warning,
      payload: row.paymentId,
      svg: qrDataUrl(row.paymentId)
    });
  }

  if (path === '/api/group' && method === 'GET') {
    const code = normalizeCode(url.searchParams.get('code'));
    if (!code) return json(request, { error: 'Missing group code.' }, 400);
    const rows = await getRows(env);
    const row = rows.find((r) => r.paymentId === code);
    if (!row) return json(request, { error: 'No booking matches that group code.' }, 404);
    return json(request, { group: await groupView(env, row) });
  }

  if (path === '/api/group/join' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const code = normalizeCode(body.code);
    if (!code) return json(request, { error: "Enter the group code from the leader's QR." }, 400);

    const rows = await getRows(env);
    const leaderRow = rows.find((r) => r.paymentId === code);
    if (!leaderRow) return json(request, { error: 'No booking matches that group code.' }, 404);

    const qrOn = leaderRow.qrGenerated || (await isMarked(env, code));
    if (!qrOn) {
      return json(
        request,
        { error: 'The leader has not generated the group QR yet. Ask them to generate it first.' },
        400
      );
    }

    let email;
    let name;
    let isGuest;
    if (payload) {
      const selfRow = rows.find((r) => r.email === payload.email);
      if (!selfRow) return json(request, { error: 'This email is no longer on the guest list.' }, 404);
      email = selfRow.email;
      name = selfRow.name;
      isGuest = false;
    } else {
      email = String(body.email || '').replace(/\s+/g, '').toLowerCase();
      name = String(body.name || '').replace(/\s+/g, ' ').trim();
      isGuest = true;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json(request, { error: 'Enter a valid email so the group can see who joined.' }, 400);
      }
      if (!name) return json(request, { error: 'Enter your name so the leader knows who joined.' }, 400);
    }

    if (email === leaderRow.email) {
      return json(
        request,
        { error: 'That is your own group code — share it with your friends instead.' },
        400
      );
    }

    const existing = await env.DB.prepare('SELECT code FROM group_members WHERE email = ? LIMIT 1')
      .bind(email)
      .first();
    if (existing?.code === code) return json(request, { error: 'You are already in this group.' }, 409);
    if (existing?.code) {
      const otherLeader = rows.find((r) => r.paymentId === existing.code);
      return json(
        request,
        {
          error: `You already joined ${otherLeader?.name || 'another'}'s group. One group per guest.`
        },
        409
      );
    }

    const members = await membersOf(env, code);
    if (leaderRow.partySize - 1 - members.length <= 0) {
      return json(
        request,
        { error: `This group is full — ${leaderRow.partySize} people are on this booking.` },
        409
      );
    }

    await env.DB.prepare(
      'INSERT INTO groups (code, created_at) VALUES (?, ?) ON CONFLICT(code) DO NOTHING'
    )
      .bind(code, new Date().toISOString())
      .run();
    await env.DB.prepare(
      'INSERT INTO group_members (code, email, name, guest, joined_at) VALUES (?, ?, ?, ?, ?)'
    )
      .bind(code, email, name, isGuest ? 1 : 0, new Date().toISOString())
      .run();

    const ownRow = rows.find((r) => r.email === email);
    const ownPassLocked = Boolean(ownRow && (ownRow.qrGenerated || (await isMarked(env, ownRow.paymentId))));

    return json(request, {
      joined: true,
      group: await groupView(env, leaderRow),
      member: { name, email },
      ownPassLocked
    });
  }

  return json(request, { error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        await ensureSchema(env);
        return await api(request, env, url);
      }
      return env.ASSETS.fetch(request);
    } catch (err) {
      return json(request, { error: err.message || 'Something went wrong.' }, 500);
    }
  }
};
