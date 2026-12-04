import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret');

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

/**
 * State shape:
 * {
 *   qr: { [paymentId]: { at: ISOString, email: string } },
 *   merges: { [friendPaymentId]: { leaderPaymentId: string, joinedAt: ISOString } },
 *   allotments: { [leaderPaymentId]: { at: ISOString, totalPeople: number, bookings: string[], deskNote?: string } }
 * }
 */
export function readStore() {
  ensureDir();
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      qr: parsed.qr || {},
      merges: parsed.merges || {},
      allotments: parsed.allotments || {}
    };
  } catch {
    return { qr: {}, merges: {}, allotments: {} };
  }
}

export function writeStore(next) {
  ensureDir();
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, STATE_FILE);
  return next;
}

/** Mutate the store and persist it. */
export function updateStore(mutator) {
  const state = readStore();
  const out = mutator(state) || state;
  return writeStore(out);
}

let cachedSecret = null;
export function sessionSecret() {
  if (cachedSecret) return cachedSecret;
  if (process.env.SESSION_SECRET) {
    cachedSecret = process.env.SESSION_SECRET;
    return cachedSecret;
  }
  ensureDir();
  try {
    const existing = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (existing) {
      cachedSecret = existing;
      return cachedSecret;
    }
  } catch {
    /* file does not exist yet */
  }
  const value = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, value, { mode: 0o600 });
  cachedSecret = value;
  return cachedSecret;
}
