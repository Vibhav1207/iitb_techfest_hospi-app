import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import QRCode from 'qrcode';

import { getRows, invalidateRows, markQrGenerated, sheetWriteEnabled } from './sheet.js';
import { readStore, sessionSecret, updateStore } from './store.js';

const app = express();
const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = sessionSecret();
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;

app.disable('x-powered-by');
// The Android app bundles its UI locally (origin https://localhost), so the API is cross-origin.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

/* ---------------------------------- auth --------------------------------- */

function signToken(email) {
  const body = Buffer.from(JSON.stringify({ email, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function readToken(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.email || Date.now() - payload.iat > SESSION_TTL) return null;
    return payload;
  } catch {
    return null;
  }
}

function bearer(req) {
  return String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
}

function auth(req, res, next) {
  const payload = readToken(bearer(req));
  if (!payload) return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  req.email = payload.email;
  return next();
}

/* ---------------------------------- qr ----------------------------------- */

const qrCache = new Map();
async function qrDataUrl(payload) {
  if (!qrCache.has(payload)) {
    const svg = await QRCode.toString(payload, {
      type: 'svg',
      margin: 1,
      width: 340,
      errorCorrectionLevel: 'M',
      color: { dark: '#0a0912', light: '#ffffff' }
    });
    qrCache.set(payload, `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  }
  return qrCache.get(payload);
}

/* --------------------------------- groups -------------------------------- */

function normalizeCode(raw) {
  const text = String(raw || '').trim().replace(/\s+/g, '');
  const match = text.match(/pay[_-][a-z0-9_-]+/i);
  if (match) return match[0].toLowerCase();
  const trailing = text.split('/').filter(Boolean).pop() || '';
  return trailing.toLowerCase();
}

async function groupView(row, store) {
  const group = store.groups[row.paymentId] || { members: [] };
  const capacity = row.partySize;
  const qrGenerated = row.qrGenerated || Boolean(store.qr[row.paymentId]);
  return {
    code: row.paymentId,
    team: row.team || '',
    leader: row.name,
    leaderEmail: row.email,
    capacity,
    seatsLeft: Math.max(0, capacity - 1 - group.members.length),
    members: group.members,
    qrGenerated,
    qr: qrGenerated ? await qrDataUrl(row.paymentId) : null
  };
}

async function findRow(predicate) {
  const rows = await getRows();
  return rows.find(predicate) || null;
}

/* -------------------------------- routes --------------------------------- */

app.get('/api/health', async (req, res) => {
  try {
    const rows = await getRows();
    res.json({ ok: true, rows: rows.length, sheetWriteEnabled: sheetWriteEnabled() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/login', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').replace(/\s+/g, '').toLowerCase();
    if (!email) return res.status(400).json({ error: 'Enter the email you booked with.' });
    const row = await findRow((r) => r.email === email);
    if (!row) {
      return res.status(404).json({ error: 'That email is not on the TechFest guest list.' });
    }
    return res.json({ token: signToken(email), name: row.name });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/me', auth, async (req, res, next) => {
  try {
    const rows = await getRows();
    const row = rows.find((r) => r.email === req.email);
    if (!row) return res.status(404).json({ error: 'This email is no longer on the guest list.' });

    const store = readStore();
    const qrGenerated = row.qrGenerated || Boolean(store.qr[row.paymentId]);
    const leaderGroup = await groupView(row, store);

    const membershipEntry = Object.entries(store.groups).find(([, group]) =>
      group.members.some((m) => m.email === req.email)
    );
    let membership = null;
    if (membershipEntry) {
      const [code] = membershipEntry;
      const leaderRow = rows.find((r) => r.paymentId === code);
      if (leaderRow) {
        const view = await groupView(leaderRow, store);
        const mine = view.members.find((m) => m.email === req.email);
        membership = { ...view, joinedAt: mine?.joinedAt || null };
      }
    }

    return res.json({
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
        // A member of someone else's group enters on that group's QR only.
        svg: membership ? null : qrGenerated ? await qrDataUrl(row.paymentId) : null,
        source: row.qrGenerated ? 'sheet' : qrGenerated ? 'local' : null,
        locked: Boolean(membership),
        lockedTo: membership ? { code: membership.code, leader: membership.leader } : null
      },
      leaderGroup,
      membership,
      sheetWriteEnabled: sheetWriteEnabled()
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/pass/generate', auth, async (req, res, next) => {
  try {
    const rows = await getRows();
    const row = rows.find((r) => r.email === req.email);
    if (!row) return res.status(404).json({ error: 'This email is no longer on the guest list.' });

    const store = readStore();
    const joined = Object.entries(store.groups).find(([, group]) =>
      group.members.some((m) => m.email === req.email)
    );
    if (joined) {
      const leaderRow = rows.find((r) => r.paymentId === joined[0]);
      return res.status(409).json({
        error: `Your own QR is locked — you are entering with ${
          leaderRow?.name || 'your group leader'
        }'s group QR.`
      });
    }

    const alreadyMarked = row.qrGenerated;
    if (!alreadyMarked) {
      updateStore((state) => {
        state.qr[row.paymentId] = { at: new Date().toISOString(), email: row.email };
        return state;
      });
    }

    let synced = alreadyMarked;
    let warning = null;
    if (!alreadyMarked) {
      if (sheetWriteEnabled()) {
        try {
          await markQrGenerated(row.paymentId, row.rowNumber);
          synced = true;
        } catch (err) {
          warning = `Saved on this server, but the Google Sheet could not be updated: ${err.message}`;
        }
      } else {
        warning =
          'Saved on this server only. Add Google service account credentials to write "QR Generated = Yes" into the sheet.';
      }
      invalidateRows();
    }

    return res.json({
      generated: true,
      synced,
      warning,
      payload: row.paymentId,
      svg: await qrDataUrl(row.paymentId)
    });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/group', async (req, res, next) => {
  try {
    const code = normalizeCode(req.query.code);
    if (!code) return res.status(400).json({ error: 'Missing group code.' });
    const row = await findRow((r) => r.paymentId === code);
    if (!row) return res.status(404).json({ error: 'No booking matches that group code.' });
    return res.json({ group: await groupView(row, readStore()) });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/group/join', async (req, res, next) => {
  try {
    const payload = readToken(bearer(req));
    const code = normalizeCode(req.body?.code);
    if (!code) return res.status(400).json({ error: "Enter the group code from the leader's QR." });

    const rows = await getRows();
    const leaderRow = rows.find((r) => r.paymentId === code);
    if (!leaderRow) return res.status(404).json({ error: 'No booking matches that group code.' });

    const store = readStore();
    const qrOn = leaderRow.qrGenerated || Boolean(store.qr[code]);
    if (!qrOn) {
      return res
        .status(400)
        .json({ error: 'The leader has not generated the group QR yet. Ask them to generate it first.' });
    }

    let email;
    let name;
    let isGuest;
    if (payload) {
      const selfRow = rows.find((r) => r.email === payload.email);
      if (!selfRow) return res.status(404).json({ error: 'This email is no longer on the guest list.' });
      email = selfRow.email;
      name = selfRow.name;
      isGuest = false;
    } else {
      email = String(req.body?.email || '').replace(/\s+/g, '').toLowerCase();
      name = String(req.body?.name || '').replace(/\s+/g, ' ').trim();
      isGuest = true;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Enter a valid email so the group can see who joined.' });
      }
      if (!name) return res.status(400).json({ error: 'Enter your name so the leader knows who joined.' });
    }

    if (email === leaderRow.email) {
      return res.status(400).json({ error: 'That is your own group code — share it with your friends instead.' });
    }

    const group = store.groups[code] || { createdAt: new Date().toISOString(), members: [] };
    if (group.members.some((m) => m.email === email)) {
      return res.status(409).json({ error: 'You are already in this group.' });
    }

    // One group per guest: their own pass is locked to the group they first joined.
    const otherGroup = Object.entries(store.groups).find(
      ([groupCode, entry]) => groupCode !== code && entry.members.some((m) => m.email === email)
    );
    if (otherGroup) {
      const otherLeader = rows.find((r) => r.paymentId === otherGroup[0]);
      return res.status(409).json({
        error: `You already joined ${otherLeader?.name || 'another'}'s group. One group per guest.`
      });
    }
    const seatsLeft = leaderRow.partySize - 1 - group.members.length;
    if (seatsLeft <= 0) {
      return res
        .status(409)
        .json({ error: `This group is full — ${leaderRow.partySize} people are on this booking.` });
    }

    group.members.push({ name, email, guest: isGuest, joinedAt: new Date().toISOString() });
    updateStore((state) => {
      state.groups[code] = group;
      return state;
    });

    const view = await groupView(leaderRow, readStore());
    const ownRow = rows.find((r) => r.email === email);
    const ownPassLocked = Boolean(
      ownRow && (ownRow.qrGenerated || readStore().qr[ownRow.paymentId])
    );
    return res.json({ joined: true, group: view, member: { name, email }, ownPassLocked });
  } catch (err) {
    return next(err);
  }
});

/* -------------------------------- download ------------------------------- */

const APK_PATH = path.resolve('apk/techfest-group-pass.apk');
app.get('/download/apk', (req, res) => {
  res.download(APK_PATH, 'techfest-group-pass.apk', (err) => {
    if (err && !res.headersSent) res.status(404).send('The APK has not been built yet.');
  });
});

/* -------------------------------- static --------------------------------- */

const publicDir = path.resolve('public');
app.use(express.static(publicDir, { extensions: ['html'] }));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  return res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('[api]', err);
  if (res.headersSent) return next(err);
  return res.status(500).json({ error: err.message || 'Something went wrong.' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`TechFest Group Pass running on http://0.0.0.0:${PORT}`);
  console.log(`Sheet writes ${sheetWriteEnabled() ? 'enabled (service account loaded)' : 'disabled (no service account)'}`);
});
