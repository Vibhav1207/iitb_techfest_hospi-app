/**
 * Hosted (Cloudflare Workers) version of the TechFest Group Pass & Desk Allocation API.
 *
 * Same endpoints as server/index.js, backed by D1 so the Android APK and Desk Scanner Web
 * share one live state.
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
      env.DB.prepare('CREATE TABLE IF NOT EXISTS qr_marks (payment_id TEXT PRIMARY KEY, at TEXT NOT NULL)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS group_merges (friend_payment_id TEXT PRIMARY KEY, leader_payment_id TEXT NOT NULL, joined_at TEXT NOT NULL)'
      ),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS allotments (leader_payment_id TEXT PRIMARY KEY, at TEXT NOT NULL, total_people INTEGER NOT NULL, total_males INTEGER NOT NULL, total_females INTEGER NOT NULL, bookings_json TEXT NOT NULL, desk_note TEXT)'
      )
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

async function getMergeFor(env, friendPaymentId) {
  return env.DB.prepare(
    'SELECT friend_payment_id, leader_payment_id, joined_at FROM group_merges WHERE lower(friend_payment_id) = lower(?) LIMIT 1'
  )
    .bind(friendPaymentId)
    .first();
}

async function getAllotment(env, leaderPaymentId) {
  const row = await env.DB.prepare(
    'SELECT leader_payment_id, at, total_people, total_males, total_females, bookings_json, desk_note FROM allotments WHERE lower(leader_payment_id) = lower(?) LIMIT 1'
  )
    .bind(leaderPaymentId)
    .first();
  if (!row) return null;
  return {
    at: row.at,
    totalPeople: row.total_people,
    totalMales: row.total_males,
    totalFemales: row.total_females,
    bookings: JSON.parse(row.bookings_json || '[]'),
    ...(row.desk_note ? { deskNote: row.desk_note } : {})
  };
}

async function buildGroupSummary(env, leaderRow, rows) {
  const byId = new Map(rows.map((r) => [r.paymentId.toLowerCase(), r]));
  const { results } = await env.DB.prepare(
    'SELECT friend_payment_id, joined_at FROM group_merges WHERE lower(leader_payment_id) = lower(?) ORDER BY joined_at'
  )
    .bind(leaderRow.paymentId)
    .all();

  const bookings = [
    {
      paymentId: leaderRow.paymentId,
      name: leaderRow.name,
      email: leaderRow.email,
      team: leaderRow.team || '',
      ticket: leaderRow.ticket || '',
      partySize: leaderRow.partySize,
      males: leaderRow.males,
      females: leaderRow.females,
      isLeader: true,
      joinedAt: null
    }
  ];

  for (const item of results || []) {
    const fRow = byId.get(String(item.friend_payment_id || '').toLowerCase());
    if (!fRow) continue;
    bookings.push({
      paymentId: fRow.paymentId,
      name: fRow.name,
      email: fRow.email,
      team: fRow.team || '',
      ticket: fRow.ticket || '',
      partySize: fRow.partySize,
      males: fRow.males,
      females: fRow.females,
      isLeader: false,
      joinedAt: item.joined_at || null
    });
  }

  const totalPeople = bookings.reduce((sum, b) => sum + b.partySize, 0);
  const totalMales = bookings.reduce((sum, b) => sum + b.males, 0);
  const totalFemales = bookings.reduce((sum, b) => sum + b.females, 0);
  const allotment = await getAllotment(env, leaderRow.paymentId);

  return {
    leaderPaymentId: leaderRow.paymentId,
    leaderName: leaderRow.name,
    leaderTeam: leaderRow.team || '',
    totalPeople,
    totalMales,
    totalFemales,
    bookingCount: bookings.length,
    bookings,
    allotment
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
    return json(request, { token: await signToken(email, env), name: row.name, paymentId: row.paymentId });
  }

  if (path === '/api/me' && method === 'GET') {
    if (!payload) return json(request, { error: 'Session expired. Please sign in again.' }, 401);
    const rows = await getRows(env);
    const row = rows.find((r) => r.email === payload.email);
    if (!row) return json(request, { error: 'This email is no longer on the guest list.' }, 404);

    const qrGenerated = row.qrGenerated || (await isMarked(env, row.paymentId));
    const mergeMeta = await getMergeFor(env, row.paymentId);
    const locked = Boolean(mergeMeta);

    let activeLeaderRow = row;
    let lockedTo = null;
    if (mergeMeta) {
      const leaderRow = rows.find(
        (r) => r.paymentId.toLowerCase() === String(mergeMeta.leader_payment_id || '').toLowerCase()
      );
      if (leaderRow) {
        activeLeaderRow = leaderRow;
        lockedTo = {
          leaderPaymentId: leaderRow.paymentId,
          leaderName: leaderRow.name,
          leaderTeam: leaderRow.team || '',
          joinedAt: mergeMeta.joined_at || null
        };
      }
    }

    const group = await buildGroupSummary(env, activeLeaderRow, rows);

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
        svg: locked ? null : qrGenerated ? qrDataUrl(row.paymentId) : null,
        source: row.qrGenerated ? 'sheet' : qrGenerated ? 'local' : null,
        locked,
        lockedTo
      },
      group,
      sheetWriteEnabled: await sheetWriteEnabled(env)
    });
  }

  if (path === '/api/pass/generate' && method === 'POST') {
    if (!payload) return json(request, { error: 'Session expired. Please sign in again.' }, 401);
    const rows = await getRows(env);
    const row = rows.find((r) => r.email === payload.email);
    if (!row) return json(request, { error: 'This email is no longer on the guest list.' }, 404);

    const mergeMeta = await getMergeFor(env, row.paymentId);
    if (mergeMeta) {
      const leaderRow = rows.find(
        (r) => r.paymentId.toLowerCase() === String(mergeMeta.leader_payment_id || '').toLowerCase()
      );
      return json(
        request,
        {
          error: `Your QR is locked — you joined ${leaderRow?.name || 'your group leader'}'s group (${mergeMeta.leader_payment_id}).`
        },
        409
      );
    }

    const alreadyMarked = row.qrGenerated;
    if (!alreadyMarked) {
      await env.DB.prepare('INSERT INTO qr_marks (payment_id, at) VALUES (?, ?) ON CONFLICT(payment_id) DO NOTHING')
        .bind(row.paymentId, new Date().toISOString())
        .run();
    }

    let synced = alreadyMarked;
    let warning = null;
    if (!alreadyMarked) {
      if (await sheetWriteEnabled(env)) {
        try {
          await markQrGenerated(env, row.paymentId);
          synced = true;
        } catch (err) {
          warning = `Saved on the server, but the Google Sheet could not be updated: ${err.message}`;
        }
      } else {
        warning =
          'Saved on this server only. Add Google service account credentials to write "QR Generated = Yes" into the sheet.';
      }
      rowsCache.at = 0;
    }

    return json(request, {
      generated: true,
      synced,
      warning,
      payload: row.paymentId,
      svg: qrDataUrl(row.paymentId)
    });
  }

  if (path === '/api/group/merge' && method === 'POST') {
    if (!payload) return json(request, { error: 'Session expired. Please sign in again.' }, 401);
    const body = await request.json().catch(() => ({}));
    const code = normalizeCode(body.code);
    if (!code) return json(request, { error: 'Scan or enter your friend\'s QR / Payment ID.' }, 400);

    const rows = await getRows(env);
    const leaderRow = rows.find((r) => r.email === payload.email);
    if (!leaderRow) return json(request, { error: 'Your email is no longer on the guest list.' }, 404);

    const friendRow = rows.find((r) => r.paymentId.toLowerCase() === code);
    if (!friendRow) return json(request, { error: 'No booking found for that QR / Payment ID.' }, 404);

    if (friendRow.paymentId === leaderRow.paymentId) {
      return json(request, { error: 'You cannot scan your own QR code.' }, 400);
    }

    const leaderMerge = await getMergeFor(env, leaderRow.paymentId);
    if (leaderMerge) {
      return json(
        request,
        {
          error: `Your QR is locked (joined ${leaderMerge.leader_payment_id}). Only the group leader can scan and add friends.`
        },
        409
      );
    }

    if (await getAllotment(env, leaderRow.paymentId)) {
      return json(request, { error: 'Your group has already been allotted at the desk.' }, 409);
    }

    const friendMerge = await getMergeFor(env, friendRow.paymentId);
    if (friendMerge) {
      if (friendMerge.leader_payment_id.toLowerCase() === leaderRow.paymentId.toLowerCase()) {
        return json(request, { error: `${friendRow.name} is already in your group.` }, 409);
      }
      return json(
        request,
        {
          error: `${friendRow.name}'s QR is already locked in another group (${friendMerge.leader_payment_id}).`
        },
        409
      );
    }

    const friendLeads = await env.DB.prepare(
      'SELECT 1 AS ok FROM group_merges WHERE lower(leader_payment_id) = lower(?) LIMIT 1'
    )
      .bind(friendRow.paymentId)
      .first();
    if (friendLeads) {
      return json(
        request,
        {
          error: `${friendRow.name} already leads a merged group. Have them scan your QR or remove their members first.`
        },
        409
      );
    }

    if (await getAllotment(env, friendRow.paymentId)) {
      return json(request, { error: `${friendRow.name}'s booking is already allotted at the desk.` }, 409);
    }

    await env.DB.prepare(
      'INSERT INTO group_merges (friend_payment_id, leader_payment_id, joined_at) VALUES (?, ?, ?)'
    )
      .bind(friendRow.paymentId, leaderRow.paymentId, new Date().toISOString())
      .run();

    const group = await buildGroupSummary(env, leaderRow, rows);
    return json(request, {
      ok: true,
      added: {
        paymentId: friendRow.paymentId,
        name: friendRow.name,
        partySize: friendRow.partySize
      },
      group
    });
  }

  if (path === '/api/group/unmerge' && method === 'POST') {
    if (!payload) return json(request, { error: 'Session expired. Please sign in again.' }, 401);
    const body = await request.json().catch(() => ({}));
    const rows = await getRows(env);
    const row = rows.find((r) => r.email === payload.email);
    if (!row) return json(request, { error: 'This email is no longer on the guest list.' }, 404);

    const targetId = normalizeCode(body.paymentId || row.paymentId);
    const selfMerge = await getMergeFor(env, row.paymentId);

    if (targetId === row.paymentId.toLowerCase() && selfMerge) {
      if (await getAllotment(env, selfMerge.leader_payment_id)) {
        return json(request, { error: 'Cannot leave — the group is already allotted at the desk.' }, 409);
      }
      await env.DB.prepare('DELETE FROM group_merges WHERE lower(friend_payment_id) = lower(?)')
        .bind(row.paymentId)
        .run();
      return json(request, { ok: true, group: await buildGroupSummary(env, row, rows) });
    }

    const friendRow = rows.find((r) => r.paymentId.toLowerCase() === targetId);
    if (!friendRow) return json(request, { error: 'Booking not found.' }, 404);

    const friendMerge = await getMergeFor(env, friendRow.paymentId);
    if (!friendMerge || friendMerge.leader_payment_id.toLowerCase() !== row.paymentId.toLowerCase()) {
      return json(request, { error: 'That booking is not merged into your group.' }, 404);
    }
    if (await getAllotment(env, row.paymentId)) {
      return json(request, { error: 'Cannot unmerge — your group is already allotted at the desk.' }, 409);
    }

    await env.DB.prepare('DELETE FROM group_merges WHERE lower(friend_payment_id) = lower(?)')
      .bind(friendRow.paymentId)
      .run();
    return json(request, { ok: true, group: await buildGroupSummary(env, row, rows) });
  }

  if (path === '/api/desk/scan' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const code = normalizeCode(body.code);
    if (!code) return json(request, { accepted: false, status: 'INVALID', error: 'No QR code provided.' }, 400);

    const rows = await getRows(env);
    const row = rows.find((r) => r.paymentId.toLowerCase() === code);
    if (!row) {
      return json(
        request,
        { accepted: false, status: 'NOT_FOUND', error: 'No booking in the sheet matches this QR code.' },
        404
      );
    }

    const mergeMeta = await getMergeFor(env, row.paymentId);
    if (mergeMeta) {
      const leaderRow = rows.find(
        (r) => r.paymentId.toLowerCase() === String(mergeMeta.leader_payment_id || '').toLowerCase()
      );
      return json(
        request,
        {
          accepted: false,
          status: 'LOCKED',
          error: `QR is LOCKED — ${row.name} (${row.paymentId}) joined ${leaderRow?.name || 'another'}'s group (${mergeMeta.leader_payment_id}). Scan the leader's QR instead.`,
          paymentId: row.paymentId,
          name: row.name,
          partySize: row.partySize,
          lockedTo: {
            leaderPaymentId: mergeMeta.leader_payment_id,
            leaderName: leaderRow?.name || '',
            leaderTeam: leaderRow?.team || ''
          }
        },
        409
      );
    }

    const group = await buildGroupSummary(env, row, rows);
    if (group.allotment) {
      return json(request, {
        accepted: false,
        status: 'ALREADY_ALLOTTED',
        error: `Already allotted for ${group.allotment.totalPeople} people at ${group.allotment.at}.`,
        group
      });
    }

    return json(request, { accepted: true, status: 'VALID', group });
  }

  if (path === '/api/desk/allot' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const code = normalizeCode(body.code);
    const deskNote = String(body.deskNote || '').trim().slice(0, 140);
    if (!code) return json(request, { error: 'No QR code provided.' }, 400);

    const rows = await getRows(env);
    const row = rows.find((r) => r.paymentId.toLowerCase() === code);
    if (!row) return json(request, { error: 'No booking matches this QR code.' }, 404);

    const mergeMeta = await getMergeFor(env, row.paymentId);
    if (mergeMeta) {
      return json(request, { error: `Cannot allot: this QR is locked to ${mergeMeta.leader_payment_id}.` }, 409);
    }

    if (await getAllotment(env, row.paymentId)) {
      return json(request, { error: 'This group has already been allotted.' }, 409);
    }

    const summary = await buildGroupSummary(env, row, rows);
    const allotment = {
      at: new Date().toISOString(),
      totalPeople: summary.totalPeople,
      totalMales: summary.totalMales,
      totalFemales: summary.totalFemales,
      bookings: summary.bookings.map((b) => b.paymentId),
      ...(deskNote ? { deskNote } : {})
    };

    await env.DB.prepare(
      'INSERT INTO allotments (leader_payment_id, at, total_people, total_males, total_females, bookings_json, desk_note) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(
        row.paymentId,
        allotment.at,
        allotment.totalPeople,
        allotment.totalMales,
        allotment.totalFemales,
        JSON.stringify(allotment.bookings),
        deskNote || null
      )
      .run();

    return json(request, {
      ok: true,
      allotment,
      group: await buildGroupSummary(env, row, rows)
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
