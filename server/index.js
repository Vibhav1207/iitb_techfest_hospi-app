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

function buildGroupSummary(leaderRow, rows, store) {
  const byId = new Map(rows.map((r) => [r.paymentId.toLowerCase(), r]));
  const leaderId = leaderRow.paymentId.toLowerCase();

  const mergedEntries = Object.entries(store.merges || {})
    .filter(([, meta]) => String(meta.leaderPaymentId || '').toLowerCase() === leaderId)
    .sort((a, b) => String(a[1].joinedAt || '').localeCompare(String(b[1].joinedAt || '')));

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

  for (const [friendId, meta] of mergedEntries) {
    const fRow = byId.get(friendId.toLowerCase());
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
      joinedAt: meta.joinedAt || null
    });
  }

  const totalPeople = bookings.reduce((sum, b) => sum + b.partySize, 0);
  const totalMales = bookings.reduce((sum, b) => sum + b.males, 0);
  const totalFemales = bookings.reduce((sum, b) => sum + b.females, 0);

  return {
    leaderPaymentId: leaderRow.paymentId,
    leaderName: leaderRow.name,
    leaderTeam: leaderRow.team || '',
    totalPeople,
    totalMales,
    totalFemales,
    bookingCount: bookings.length,
    bookings,
    allotment: store.allotments?.[leaderRow.paymentId] || null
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
    return res.json({ token: signToken(email), name: row.name, paymentId: row.paymentId });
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
    const mergeMeta = store.merges?.[row.paymentId] || null;
    const locked = Boolean(mergeMeta);

    let activeLeaderRow = row;
    let lockedTo = null;
    if (mergeMeta) {
      const leaderRow = rows.find(
        (r) => r.paymentId.toLowerCase() === String(mergeMeta.leaderPaymentId || '').toLowerCase()
      );
      if (leaderRow) {
        activeLeaderRow = leaderRow;
        lockedTo = {
          leaderPaymentId: leaderRow.paymentId,
          leaderName: leaderRow.name,
          leaderTeam: leaderRow.team || '',
          joinedAt: mergeMeta.joinedAt || null
        };
      }
    }

    const group = buildGroupSummary(activeLeaderRow, rows, store);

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
        svg: locked ? null : qrGenerated ? await qrDataUrl(row.paymentId) : null,
        source: row.qrGenerated ? 'sheet' : qrGenerated ? 'local' : null,
        locked,
        lockedTo
      },
      group,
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
    const mergeMeta = store.merges?.[row.paymentId];
    if (mergeMeta) {
      const leaderRow = rows.find(
        (r) => r.paymentId.toLowerCase() === String(mergeMeta.leaderPaymentId || '').toLowerCase()
      );
      return res.status(409).json({
        error: `Your QR is locked — you joined ${leaderRow?.name || 'your group leader'}'s group (${mergeMeta.leaderPaymentId}).`
      });
    }

    const alreadyMarked = row.qrGenerated;
    if (!alreadyMarked && !store.qr[row.paymentId]) {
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

app.post('/api/group/merge', auth, async (req, res, next) => {
  try {
    const code = normalizeCode(req.body?.code);
    if (!code) return res.status(400).json({ error: 'Scan or enter your friend\'s QR / Payment ID.' });

    const rows = await getRows();
    const leaderRow = rows.find((r) => r.email === req.email);
    if (!leaderRow) return res.status(404).json({ error: 'Your email is no longer on the guest list.' });

    const friendRow = rows.find((r) => r.paymentId.toLowerCase() === code);
    if (!friendRow) return res.status(404).json({ error: 'No booking found for that QR / Payment ID.' });

    if (friendRow.paymentId === leaderRow.paymentId) {
      return res.status(400).json({ error: 'You cannot scan your own QR code.' });
    }

    const store = readStore();

    if (store.merges?.[leaderRow.paymentId]) {
      const topLeaderId = store.merges[leaderRow.paymentId].leaderPaymentId;
      return res.status(409).json({
        error: `Your QR is locked (joined ${topLeaderId}). Only the group leader can scan and add friends.`
      });
    }

    if (store.allotments?.[leaderRow.paymentId]) {
      return res.status(409).json({ error: 'Your group has already been allotted at the desk.' });
    }

    const friendMerge = store.merges?.[friendRow.paymentId];
    if (friendMerge) {
      if (friendMerge.leaderPaymentId.toLowerCase() === leaderRow.paymentId.toLowerCase()) {
        return res.status(409).json({ error: `${friendRow.name} is already in your group.` });
      }
      return res.status(409).json({
        error: `${friendRow.name}'s QR is already locked in another group (${friendMerge.leaderPaymentId}).`
      });
    }

    const friendHasMergedOthers = Object.values(store.merges || {}).some(
      (m) => String(m.leaderPaymentId || '').toLowerCase() === friendRow.paymentId.toLowerCase()
    );
    if (friendHasMergedOthers) {
      return res.status(409).json({
        error: `${friendRow.name} already leads a merged group. Have them scan your QR or remove their members first.`
      });
    }

    if (store.allotments?.[friendRow.paymentId]) {
      return res.status(409).json({ error: `${friendRow.name}'s booking is already allotted at the desk.` });
    }

    const nextStore = updateStore((state) => {
      state.merges[friendRow.paymentId] = {
        leaderPaymentId: leaderRow.paymentId,
        joinedAt: new Date().toISOString()
      };
      return state;
    });

    const group = buildGroupSummary(leaderRow, rows, nextStore);
    return res.json({
      ok: true,
      added: {
        paymentId: friendRow.paymentId,
        name: friendRow.name,
        partySize: friendRow.partySize
      },
      group
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/group/unmerge', auth, async (req, res, next) => {
  try {
    const rows = await getRows();
    const row = rows.find((r) => r.email === req.email);
    if (!row) return res.status(404).json({ error: 'This email is no longer on the guest list.' });

    const targetId = normalizeCode(req.body?.paymentId || row.paymentId);
    const store = readStore();

    // Case 1: locked member leaving their leader's group
    if (targetId === row.paymentId.toLowerCase() && store.merges?.[row.paymentId]) {
      const leaderId = store.merges[row.paymentId].leaderPaymentId;
      if (store.allotments?.[leaderId]) {
        return res.status(409).json({ error: 'Cannot leave — the group is already allotted at the desk.' });
      }
      const nextStore = updateStore((state) => {
        delete state.merges[row.paymentId];
        return state;
      });
      return res.json({ ok: true, group: buildGroupSummary(row, rows, nextStore) });
    }

    // Case 2: leader removing a merged friend
    const friendRow = rows.find((r) => r.paymentId.toLowerCase() === targetId);
    if (!friendRow) return res.status(404).json({ error: 'Booking not found.' });

    const merge = store.merges?.[friendRow.paymentId];
    if (!merge || merge.leaderPaymentId.toLowerCase() !== row.paymentId.toLowerCase()) {
      return res.status(404).json({ error: 'That booking is not merged into your group.' });
    }
    if (store.allotments?.[row.paymentId]) {
      return res.status(409).json({ error: 'Cannot unmerge — your group is already allotted at the desk.' });
    }

    const nextStore = updateStore((state) => {
      delete state.merges[friendRow.paymentId];
      return state;
    });
    return res.json({ ok: true, group: buildGroupSummary(row, rows, nextStore) });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------ desk scanner ----------------------------- */

app.post('/api/desk/scan', async (req, res, next) => {
  try {
    const code = normalizeCode(req.body?.code);
    if (!code) return res.status(400).json({ accepted: false, status: 'INVALID', error: 'No QR code provided.' });

    const rows = await getRows();
    const row = rows.find((r) => r.paymentId.toLowerCase() === code);
    if (!row) {
      return res.status(404).json({
        accepted: false,
        status: 'NOT_FOUND',
        error: 'No booking in the sheet matches this QR code.'
      });
    }

    const store = readStore();
    const mergeMeta = store.merges?.[row.paymentId];
    if (mergeMeta) {
      const leaderRow = rows.find(
        (r) => r.paymentId.toLowerCase() === String(mergeMeta.leaderPaymentId || '').toLowerCase()
      );
      return res.status(409).json({
        accepted: false,
        status: 'LOCKED',
        error: `QR is LOCKED — ${row.name} (${row.paymentId}) joined ${leaderRow?.name || 'another'}'s group (${mergeMeta.leaderPaymentId}). Scan the leader's QR instead.`,
        paymentId: row.paymentId,
        name: row.name,
        partySize: row.partySize,
        lockedTo: {
          leaderPaymentId: mergeMeta.leaderPaymentId,
          leaderName: leaderRow?.name || '',
          leaderTeam: leaderRow?.team || ''
        }
      });
    }

    const group = buildGroupSummary(row, rows, store);
    if (group.allotment) {
      return res.json({
        accepted: false,
        status: 'ALREADY_ALLOTTED',
        error: `Already allotted for ${group.allotment.totalPeople} people at ${group.allotment.at}.`,
        group
      });
    }

    return res.json({
      accepted: true,
      status: 'VALID',
      group
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/desk/allot', async (req, res, next) => {
  try {
    const code = normalizeCode(req.body?.code);
    const deskNote = String(req.body?.deskNote || '').trim().slice(0, 140);
    if (!code) return res.status(400).json({ error: 'No QR code provided.' });

    const rows = await getRows();
    const row = rows.find((r) => r.paymentId.toLowerCase() === code);
    if (!row) return res.status(404).json({ error: 'No booking matches this QR code.' });

    const store = readStore();
    const mergeMeta = store.merges?.[row.paymentId];
    if (mergeMeta) {
      return res.status(409).json({
        error: `Cannot allot: this QR is locked to ${mergeMeta.leaderPaymentId}.`
      });
    }

    if (store.allotments?.[row.paymentId]) {
      return res.status(409).json({ error: 'This group has already been allotted.' });
    }

    const summary = buildGroupSummary(row, rows, store);
    const allotment = {
      at: new Date().toISOString(),
      totalPeople: summary.totalPeople,
      totalMales: summary.totalMales,
      totalFemales: summary.totalFemales,
      bookings: summary.bookings.map((b) => b.paymentId),
      ...(deskNote ? { deskNote } : {})
    };

    const nextStore = updateStore((state) => {
      state.allotments[row.paymentId] = allotment;
      return state;
    });

    return res.json({
      ok: true,
      allotment,
      group: buildGroupSummary(row, rows, nextStore)
    });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------ static files ----------------------------- */

app.use(express.static(path.resolve('public'), { extensions: ['html'] }));

app.get('/download/apk', (req, res) => {
  const apk = path.resolve('apk/techfest-group-pass.apk');
  res.download(apk, 'techfest-group-pass.apk', (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'APK not built yet.' });
  });
});

app.use((req, res) => {
  res.sendFile(path.resolve('public/index.html'));
});

app.use((err, req, res, _next) => {
  console.error('[server]', err);
  res.status(500).json({ error: err.message || 'Server error' });
});

app.listen(PORT, () => {
  console.log(`TechFest Group Pass listening on http://localhost:${PORT}`);
});
