/**
 * Google Sheet access.
 *
 * Reads: the Sheets API when a service account is configured, otherwise the
 * public CSV export (the sheet is shared read-only to anyone with the link).
 * Writes: the "QR Generated" column, which needs a service account.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHEET_ID = process.env.SHEET_ID || '1yi595VqgXY20ubeW017m1OqWFzXmPeZSmO3cfLfOBFE';
const SHEET_GID = process.env.SHEET_GID || '0';
const QR_COLUMN = (process.env.QR_COLUMN || 'L').toUpperCase();
const CACHE_MS = 15_000;

const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const normEmail = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();

let cachedCreds;
function credentials() {
  if (cachedCreds !== undefined) return cachedCreds;
  cachedCreds = null;
  try {
    const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (raw && raw.trim()) {
      const text = raw.trim().startsWith('{')
        ? raw
        : fs.readFileSync(path.resolve(raw.trim()), 'utf8');
      const parsed = JSON.parse(text);
      if (parsed.client_email && parsed.private_key) {
        cachedCreds = { email: parsed.client_email, key: parsed.private_key };
      }
    } else if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_PRIVATE_KEY) {
      cachedCreds = {
        email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
        key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n')
      };
    }
  } catch (err) {
    console.warn('[sheet] could not load service account credentials:', err.message);
    cachedCreds = null;
  }
  return cachedCreds;
}

export function sheetWriteEnabled() {
  return Boolean(credentials());
}

let tokenCache = { value: null, exp: 0 };
async function accessToken() {
  const creds = credentials();
  if (!creds) throw new Error('Google service account credentials are not configured');
  if (tokenCache.value && Date.now() < tokenCache.exp - 60_000) return tokenCache.value;

  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({
    iss: creds.email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  })}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(creds.key).toString('base64url');

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`
    })
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Google auth failed (${res.status}): ${text.slice(0, 200)}`);
  const data = JSON.parse(text);
  tokenCache = { value: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return tokenCache.value;
}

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

let cache = { at: 0, rows: [], source: 'none' };

async function readViaApi() {
  const token = await accessToken();
  const range = `A1:${QR_COLUMN}`;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(
    range
  )}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const text = await res.text();
  if (!res.ok) throw new Error(`Google Sheets read failed (${res.status}): ${text.slice(0, 200)}`);
  return toRows(JSON.parse(text).values || []);
}

async function readViaPublicCsv() {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${encodeURIComponent(
    SHEET_GID
  )}`;
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Sheet export failed (${res.status})`);
  return toRows(parseCsv(await res.text()));
}

export async function getRows({ force = false } = {}) {
  if (!force && cache.rows.length && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const viaApi = sheetWriteEnabled();
  const rows = viaApi ? await readViaApi() : await readViaPublicCsv();
  cache = { at: Date.now(), rows, source: viaApi ? 'api' : 'public' };
  return rows;
}

export function invalidateRows() {
  cache = { at: 0, rows: cache.rows, source: cache.source };
}

/** Mark "QR Generated" = Yes for a booking row. Requires a service account. */
export async function markQrGenerated(paymentId, rowNumber) {
  if (!rowNumber) throw new Error('Row number unknown, cannot update the sheet');
  const token = await accessToken();
  const range = `${QR_COLUMN}${rowNumber}`;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(
    range
  )}?valueInputOption=RAW`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ range, majorDimension: 'ROWS', values: [['Yes']] })
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Google Sheets update failed (${res.status}): ${text.slice(0, 200)}`);
  const row = cache.rows.find((r) => r.paymentId === paymentId);
  if (row) row.qrGenerated = true;
  return true;
}
