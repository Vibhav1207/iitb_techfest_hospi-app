const $ = (sel, root = document) => root.querySelector(sel);
function registeredEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter or scan a valid registered email.');
  return email;
}
const WEB_URL_KEY = 'tf.webApiBase';
const OP_TOKEN_KEY = 'tf.operatorToken';
const OP_META_KEY = 'tf.operatorMeta';

let operatorToken = localStorage.getItem(OP_TOKEN_KEY) || '';
let operatorMeta = null;
try { operatorMeta = JSON.parse(localStorage.getItem(OP_META_KEY) || 'null'); } catch { operatorMeta = null; }
let lastLiveVersion = null;
let lastDisplayedAllotment = null;
let leaderLookupGeneration = 0;
const displayPublicationOperations = new Map();
const activeLeaderLookups = new Set();

function updateCounterBadge() {
  const el = $('#counterBadge');
  if (!el) return;
  if (!operatorToken || !operatorMeta) {
    el.textContent = 'Not Signed In';
    return;
  }
  if (operatorMeta.counter_id) {
    el.textContent = `Counter ${String(operatorMeta.counter_id).padStart(2, '0')}`;
  } else {
    el.textContent = 'Admin';
  }
}

const webApiBase = () => {
  const saved = localStorage.getItem(WEB_URL_KEY);
  const raw = saved || window.__WEB_API_BASE__ || window.__API_BASE__ || '';
  return String(raw).replace(/\/+$/, '');
};

const ICONS = {
  qr: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3z"/><path d="M17 17h4v4h-4z"/></svg>`,
  mail: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>`,
  users: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  userPlus: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>`,
  clip: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>`,
  pencil: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  bed: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/></svg>`,
  search: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`,
  male: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="14" r="5"/><path d="M19 5l-5.4 5.4"/><path d="M15 5h4v4"/></svg>`,
  female: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="5"/><path d="M12 14v7"/><path d="M9 18h6"/></svg>`,
  hostel: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 21v-4h6v4M8 7h2M14 7h2M8 11h2M14 11h2"/></svg>`,
  camera: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`,
  eye: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`
};

let leader = null;
let pendingMembers = [];
let lastAllotment = null;
let scanStream = null;
let scanTimer = null;

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])
  );

const normRoomId = (value) => String(value ?? '').trim();
const roomKey = (hostel, room) => `${String(hostel ?? '').trim()}::${normRoomId(room)}`;
const splitRoomKey = (key) => {
  const s = String(key ?? '');
  const idx = s.indexOf('::');
  return idx >= 0 ? [s.slice(0, idx), s.slice(idx + 2)] : [s, ''];
};

function toast(text, kind = 'info') {
  const el = $('#toast');
  el.textContent = text;
  el.className = `toast ${kind}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 4500);
}

async function webApi(path, { method = 'GET', body, timeoutMs = 45000, headers: extraHeaders = {}, accept202 = false, timing = null } = {}) {
  const base = webApiBase();
  if (!base) throw new Error('Website server URL is not configured. Tap the Server icon at the top.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  const headers = new Headers({
    'x-request-id': `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  });
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  if (body) headers.set('content-type', 'application/json');
  if (operatorToken) headers.set('authorization', `Bearer ${operatorToken}`);
  const requestBody = body ? JSON.stringify(body) : undefined;
  try {
    if (timing) timing.dispatchAt = performance.now();
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: requestBody,
      signal: ctrl.signal
    });
    if (timing) {
      timing.responseAt = performance.now();
      timing.httpStatus = res.status;
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Server took too long to respond. Please tap again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 304) {
    return { ok: true, notModified: true };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore non-JSON */
  } finally {
    if (timing) timing.bodyReadAt = performance.now();
  }
  if (res.status === 202 && accept202) return { ...(data || {}), httpStatus: 202 };
  if (res.status === 401 && path !== '/api/app/desk-login') {
    operatorToken = '';
    operatorMeta = null;
    localStorage.removeItem(OP_TOKEN_KEY);
    localStorage.removeItem(OP_META_KEY);
    updateCounterBadge();
    openLoginModal();
  }
  if (!res.ok || (data && data.ok === false)) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function resetAll() {
  leaderLookupGeneration += 1;
  leader = null;
  pendingMembers = [];
  lastAllotment = null;
  lastLiveVersion = null;
  loadWaitingSummary();
  setInterval(() => {
    if (!document.hidden) loadWaitingSummary();
  }, 4000);
  render();
}

async function handleNextAllotment() {
  if (operatorMeta && operatorMeta.counter_id) {
    const btn = $('#nextGroupBtn');
    const orig = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>Clearing Display...</span>';
    }
    try {
      const res = await webApi('/api/live/clear', {
        method: 'POST',
        body: { expected_version: lastLiveVersion }
      });
      if (!res || !res.ok) {
        throw new Error(res?.error || 'Could not clear live display.');
      }
    } catch (err) {
      toast(`Live display clear failed: ${err.message}`, 'error');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
      return;
    }
  }
  resetAll();
}

function computeTotals() {
  if (!leader) return { males: 0, females: 0, total: 0 };
  const b = leader.booking;
  let males = b.males || 0;
  let females = b.females || 0;
  for (const m of pendingMembers) {
    males += m.own_males ?? m.males ?? 0;
    females += m.own_females ?? m.females ?? 0;
  }
  return { males, females, total: males + females };
}

function newDisplayIntentId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const value = Math.floor(Math.random() * 16);
    return (ch === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

const waitBriefly = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function notifyDisplayPublication(operation, outcome, isCurrent) {
  const noticeKey = `${outcome.status}:${outcome.detail || outcome.error || ''}`;
  if (operation.lastNotice === noticeKey) return;
  operation.lastNotice = noticeKey;
  if (outcome.status === 'confirmed') {
    toast(outcome.alreadyDisplayed
      ? 'Allotment is already displayed on the current counter.'
      : 'Allotment displayed on the current counter.', 'ok');
  } else if (outcome.status === 'pending') {
    const detail = outcome.detail ? ` ${outcome.detail}` : '';
    toast(`Allotment details are shown; live display publication is still pending.${detail}`, 'info');
  } else if (outcome.status === 'superseded' && isCurrent()) {
    toast('Allotment details are shown; a newer counter action took display focus.', 'info');
  } else if (outcome.status === 'failed') {
    toast(`Live display update failed: ${outcome.error}`, 'error');
  }
}

async function reconcileDisplayPublication(operation, isCurrent) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!isCurrent()) {
      operation.state = 'superseded';
      return { status: 'superseded' };
    }
    let status;
    try {
      status = await webApi(`/api/allocation-requests/${encodeURIComponent(operation.requestId)}`, {
        timeoutMs: 10000,
        accept202: true
      });
    } catch (err) {
      operation.state = 'pending';
      return { status: 'pending', detail: `Status check failed: ${err.message}` };
    }
    const receipt = status?.result || status;
    if (status?.state === 'COMMITTED' && receipt?.recovered && receipt.allotted) {
      operation.state = 'confirmed';
      lastDisplayedAllotment = { paymentId: operation.paymentId, revision: operation.displayRevision };
      return { status: 'confirmed', reconciled: true };
    }
    if (status?.state === 'FAILED') {
      operation.state = 'failed';
      return { status: 'failed', error: status.error || 'The backend marked the display lookup as failed.' };
    }
    if (status?.state === 'COMMITTED') {
      operation.state = 'failed';
      return { status: 'failed', error: receipt?.error || 'The backend committed the lookup without confirming the display publication.' };
    }
    if (status?.state === 'PROCESSING' && attempt === 0) {
      await waitBriefly(250);
      continue;
    }
    operation.state = 'pending';
    return { status: 'pending' };
  }
  operation.state = 'pending';
  return { status: 'pending' };
}

function publishExistingAllotment(query, paymentId, generation, cancelWhenModalCloses = false) {
  if (!operatorToken || operatorMeta?.role !== 'operator' || !operatorMeta?.counter_id) {
    return Promise.resolve({ status: 'unavailable' });
  }
  const key = String(paymentId || '').trim().toLowerCase();
  const isCurrent = () => generation === leaderLookupGeneration &&
    String(leader?.booking?.payment_id || '').toLowerCase() === key &&
    (!cancelWhenModalCloses || !$('#liveViewModal').classList.contains('hidden'));
  const existing = displayPublicationOperations.get(key);
  if (existing?.generation === generation) {
    if (existing.promise) return existing.promise;
    if (existing.state === 'pending') {
      existing.promise = reconcileDisplayPublication(existing, isCurrent)
        .then((outcome) => {
          notifyDisplayPublication(existing, outcome, isCurrent);
          return outcome;
        })
        .finally(() => { existing.promise = null; });
      return existing.promise;
    }
  }

  const operation = { paymentId, generation, requestId: null, displayRevision: null, state: 'starting', promise: null };
  displayPublicationOperations.set(key, operation);
  operation.lastNotice = 'checking:';
  toast('Allotment details are shown; checking the current counter display.', 'info');
  const run = async () => {
    try {
      const current = await webApi('/api/live/intent');
      if (!isCurrent()) return { status: 'superseded' };
      if (!Number.isInteger(current?.revision)) throw new Error('Counter display revision is unavailable.');
      if (lastDisplayedAllotment?.paymentId === paymentId && lastDisplayedAllotment.revision === current.revision) {
        operation.state = 'confirmed';
        return { status: 'confirmed', alreadyDisplayed: true };
      }

      operation.requestId = newDisplayIntentId();
      const intent = await webApi('/api/live/intent', {
        method: 'POST',
        body: { request_id: operation.requestId, expected_revision: current.revision }
      });
      if (!isCurrent()) return { status: 'superseded' };
      if (!intent?.ok || !Number.isInteger(intent.revision)) {
        throw new Error(intent?.error || 'Counter display intent was not registered.');
      }
      operation.displayRevision = intent.revision + 1;
      operation.state = 'publishing';

      const result = await webApi('/api/app/lookup', {
        method: 'POST',
        body: { query, display_intent: operation.requestId },
        headers: { 'X-Request-ID': operation.requestId },
        accept202: true
      });
      if (result?.httpStatus === 202 || result?.state === 'PROCESSING') {
        return reconcileDisplayPublication(operation, isCurrent);
      }
      if (result?.allotted && result.live_version == null) {
        operation.state = 'superseded';
        return { status: 'superseded' };
      }
      if (!result?.allotted || result.live_version == null) {
        throw new Error('The existing allotment was found, but the counter display was not updated.');
      }
      operation.state = 'confirmed';
      lastLiveVersion = result.live_version;
      lastDisplayedAllotment = { paymentId, revision: operation.displayRevision };
      return { status: 'confirmed' };
    } catch (err) {
      if (err.status === 409 && err.message === 'A newer counter action superseded this scan.') {
        operation.state = 'superseded';
        return { status: 'superseded' };
      }
      operation.state = 'failed';
      return { status: 'failed', error: err.message };
    }
  };
  const operationPromise = run().then((outcome) => {
    notifyDisplayPublication(operation, outcome, isCurrent);
    return outcome;
  }).finally(() => {
    operation.promise = null;
  });
  operation.promise = operationPromise;
  for (const [otherKey, other] of displayPublicationOperations) {
    if (otherKey !== key && !other.promise && other.state !== 'pending') displayPublicationOperations.delete(otherKey);
  }
  return operation.promise;
}

async function lookupLeader(query, { intentionalScan = false } = {}) {
  const q = registeredEmail(query);
  if (!q) return;
  const lookupKey = q.toLowerCase();
  if (activeLeaderLookups.has(lookupKey)) return;
  activeLeaderLookups.add(lookupKey);
  const generation = ++leaderLookupGeneration;
  try {
    const res = await webApi('/api/app/lookup', { method: 'POST', body: { query: q } });
    if (generation !== leaderLookupGeneration) return;
    res.booking.email = registeredEmail(res.booking.email);
    leader = res;
    pendingMembers = [];
    lastAllotment = null;
    if (res.booking?.locked) {
      toast(`Locked QR: merged into ${res.booking.merged_into?.email}`, 'error');
    } else if (res.allotted) {
      toast('This leader is already allotted rooms.', 'info');
    } else {
      toast(`Leader ready: ${res.booking.name}`, 'ok');
    }
    loadWaitingSummary();
    setInterval(() => {
      if (!document.hidden) loadWaitingSummary();
    }, 4000);
    render();
    if (intentionalScan && res.allotted && operatorMeta?.role === 'operator' && operatorMeta?.counter_id) {
      await publishExistingAllotment(q, res.booking.payment_id, generation);
    }
  } finally {
    activeLeaderLookups.delete(lookupKey);
  }
}

let addingMember = false;
async function addGroupMember(query) {
  const q = registeredEmail(query);
  if (!q || !leader || addingMember) return;
  addingMember = true;
  try {
    const res = await webApi('/api/app/lookup', { method: 'POST', body: { query: q } });
    const m = res.booking;
    if (!m) throw new Error('Booking not found.');
    if (m.payment_id === leader.booking.payment_id) {
      throw new Error('This is already the primary group.');
    }
    if (pendingMembers.some((x) => x.payment_id === m.payment_id)) {
      throw new Error(`${m.name} (${m.email || "Email unavailable"}) is already added.`);
    }
    if ((leader.booking.merged_members || []).some((x) => x.payment_id === m.payment_id)) {
      throw new Error(`${m.name} (${m.email || "Email unavailable"}) is already merged.`);
    }
    if (m.locked) {
      throw new Error(`${m.name} (${m.email || "Email unavailable"}) is already merged into ${m.merged_into?.email}.`);
    }
    if (res.allotted) {
      throw new Error(`${m.name} (${m.email || "Email unavailable"}) is already allotted rooms.`);
    }
    pendingMembers.push(m);
    toast(`Added ${m.team || m.name} to group.`, 'ok');
    loadWaitingSummary();
    setInterval(() => {
      if (!document.hidden) loadWaitingSummary();
    }, 4000);
    render();
  } finally {
    addingMember = false;
  }
}

let allotting = false;
function logAllotmentTiming(timing, response, renderedAt, recoveryTiming = null) {
  const elapsed = (end, start) => Number.isFinite(end) && Number.isFinite(start)
    ? Math.round((end - start) * 10) / 10
    : null;
  const serverReportedMs = response?.timing_ms == null ? null : Number(response.timing_ms);
  const metrics = {
    clickToDispatch: elapsed(timing.dispatchAt, timing.clickAt),
    allocationResponseWait: elapsed(timing.responseAt, timing.dispatchAt),
    responseBodyRead: elapsed(timing.bodyReadAt, timing.responseAt),
    responseToRender: elapsed(renderedAt, timing.bodyReadAt),
    totalClickToRender: elapsed(renderedAt, timing.clickAt),
    recoveryDispatch: recoveryTiming ? elapsed(recoveryTiming.dispatchAt, timing.clickAt) : null,
    recoveryResponseWait: recoveryTiming ? elapsed(recoveryTiming.responseAt, recoveryTiming.dispatchAt) : null,
    recoveryDuration: recoveryTiming ? elapsed(recoveryTiming.bodyReadAt, recoveryTiming.dispatchAt) : null,
    backendReported: Number.isFinite(serverReportedMs) ? serverReportedMs : null,
    httpStatus: timing.httpStatus,
    recoveryHttpStatus: recoveryTiming?.httpStatus ?? null
  };
  console.info('[Allotment timing ms]', metrics);
  return metrics;
}

function formatDiagnosticDuration(milliseconds) {
  if (!Number.isFinite(milliseconds)) return 'Unavailable';
  return `${milliseconds.toFixed(1)} ms (${(milliseconds / 1000).toFixed(3)} s)`;
}

const backendTimingLabels = {
  authentication_ms: 'Authentication',
  recovery_coordination_ms: 'Recovery coordination',
  sheet_validation_ms: 'Sheet validation',
  database_connection_ms: 'Database connection',
  lock_waiting_ms: 'Lock waiting',
  booking_lookup_ms: 'Booking lookup',
  allocation_algorithm_ms: 'Allocation algorithm',
  database_writes_ms: 'Database writes',
  live_display_publication_ms: 'Live display publication',
  commit_ms: 'Commit',
  response_preparation_ms: 'Response preparation',
  total_application_ms: 'Total application processing',
  recovery_connection_ms: 'Recovery database connection',
  recovery_schema_check_ms: 'Recovery schema check',
  recovery_request_lock_ms: 'Recovery request lock',
  recovery_registration_ms: 'Recovery request registration',
  recovery_finalization_ms: 'Recovery finalization',
  notification_outbox_enqueue_ms: 'Notification outbox enqueue',
  sheet_outbox_enqueue_ms: 'Sheet outbox enqueue'
};

function backendTimingLabel(stage) {
  return backendTimingLabels[stage] || stage.replace(/_ms$/, '').replace(/_/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function renderBackendTimingDiagnostics(diagnostics) {
  const stages = diagnostics?.stages_ms && typeof diagnostics.stages_ms === 'object'
    ? { ...diagnostics.stages_ms }
    : {};
  if (diagnostics?.total_ms != null && !Object.prototype.hasOwnProperty.call(stages, 'total_application_ms')) {
    stages.total_application_ms = diagnostics.total_ms;
  }
  const rows = Object.entries(stages).map(([name, value]) => `
    <span title="${esc(name)}">${esc(backendTimingLabel(name))}</span>
    <b>${formatDiagnosticDuration(Number(value))}</b>`).join('');
  if (!rows) {
    return '<p class="hint" style="margin:8px 0 0">Backend stage timing was not included in this response.</p>';
  }
  const scope = diagnostics.timing_scope
    ? `<p class="hint" style="margin:8px 0 0">${esc(diagnostics.timing_scope)}</p>`
    : '';
  const overlaps = Array.isArray(diagnostics.overlapping) && diagnostics.overlapping.length
    ? '<p class="hint" style="margin:8px 0 0">Backend stages can overlap; do not add them together. Total application processing is the backend scope total.</p>'
    : '';
  return `
    <div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border-subtle)">
      <b style="font-size:12px">Backend timing stages</b>
      <div style="display:grid;grid-template-columns:1fr auto;gap:4px 10px;margin-top:6px;font-size:12px">${rows}</div>
      ${overlaps}${scope}
    </div>`;
}

function renderAllocationDiagnostics(metrics, backendDiagnostics = null) {
  const rows = [
    ['Click to request dispatch', metrics.clickToDispatch],
    ['API response wait', metrics.allocationResponseWait],
    ['Response body processing', metrics.responseBodyRead],
    ['Response to result render', metrics.responseToRender],
    ['Total allocation duration', metrics.totalClickToRender],
    ['Backend reported', metrics.backendReported]
  ];
  if (metrics.recoveryDispatch != null) {
    rows.push(['Recovery request duration', metrics.recoveryDuration]);
  }
  return `
    <div style="display:grid;grid-template-columns:1fr auto;gap:4px 10px;font-size:12px">
      ${rows.map(([label, value]) => `<span>${label}</span><b>${formatDiagnosticDuration(value)}</b>`).join('')}
      <span>HTTP response status</span><b>${Number.isFinite(metrics.httpStatus) ? metrics.httpStatus : 'Unavailable'}</b>
      ${metrics.recoveryHttpStatus != null ? `<span>Recovery HTTP status</span><b>${metrics.recoveryHttpStatus}</b>` : ''}
    </div>
    ${renderBackendTimingDiagnostics(backendDiagnostics)}`;
}

function renderAllotmentWithDiagnostics(timing, response, recoveryTiming = null) {
  loadWaitingSummary();
  setInterval(() => {
    if (!document.hidden) loadWaitingSummary();
  }, 4000);
  render();
  const metrics = logAllotmentTiming(timing, response, performance.now(), recoveryTiming);
  if (lastAllotment) lastAllotment.performanceDiagnostics = metrics;
  const output = $('#allocationDiagnosticsValues');
  if (output) output.innerHTML = renderAllocationDiagnostics(metrics, response?.timing_diagnostics);
}

async function confirmAllotment() {
  if (!leader || allotting) return;
  const timing = { clickAt: performance.now() };
  allotting = true;
  const btn = $('#confirmAllotBtn');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span>Allotting Rooms...</span>`;
  }
  const note = ($('#allotNote')?.value || '').trim();
  let leaderEmail;
  try {
    // Keep the lookup identity for this request, including timeout recovery.
    leaderEmail = registeredEmail(leader.booking.email);
    const members = pendingMembers.map((m) => ({ email: registeredEmail(m.email) }));
    const res = await webApi('/api/app/allot', {
      method: 'POST',
      body: {
        leader: { email: leaderEmail },
        members,
        note
      },
      timing
    });
    lastAllotment = res;
    lastLiveVersion = res.live_version || null;
    if (res.waiting_summary) updateWaitingBanner(res.waiting_summary);
    if (res.allotment_status === 'PARTIALLY_ALLOTTED') {
      toast('Partial allotment saved; remaining members added to waiting list.', 'info');
    } else if (res.allotment_status === 'WAITING') {
      toast('No beds available; group added to priority waiting list.', 'info');
    } else {
      toast('Rooms allotted. Sheets sync is queued.', 'ok');
    }
    renderAllotmentWithDiagnostics(timing, res);
  } catch (err) {
    if (err.data?.waiting_summary) updateWaitingBanner(err.data.waiting_summary);
    if (err.status === 409 && err.data?.waiting_paused) {
      toast(err.message || 'New allotments paused. Clearing priority waiting list.', 'error');
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = origHtml;
      }
      return;
    }
    if (err.status === 409 && err.data?.already && (err.data?.rooms?.length || err.data?.waiting)) {
      lastAllotment = err.data;
      toast(err.data?.rooms?.length ? 'Rooms already allotted!' : 'Group already in waiting list!', 'info');
      renderAllotmentWithDiagnostics(timing, err.data);
      return;
    }
    if (err.status === 503 || (err.status >= 400 && err.status < 500)) {
      toast(err.message, 'error');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
      return;
    }
    // If the request timed out or dropped after the server already committed, recover the allotted rooms.
    try {
      const recoveryTiming = { clickAt: timing.clickAt };
      const check = await webApi('/api/app/lookup', {
        method: 'POST',
        body: { email: registeredEmail(leaderEmail) },
        timeoutMs: 15000,
        timing: recoveryTiming
      });
      if (check.allotted) {
        lastAllotment = check;
        toast('Rooms allotted. Sheets sync is queued.', 'ok');
        renderAllotmentWithDiagnostics(timing, check, recoveryTiming);
        return;
      }
    } catch {
      /* fall through to original error */
    }
    toast(err.message, 'error');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  } finally {
    allotting = false;
  }
}

function renderRoomsResult(data) {
  const b = data.booking;
  const rooms = data.rooms || [];
  const members = data.members || [];
  const w = data.waiting || null;
  const status = data.allotment_status || (w && (w.remaining_males > 0 || w.remaining_females > 0) ? (rooms.length ? 'PARTIALLY_ALLOTTED' : 'WAITING') : 'FULLY_ALLOTTED');
  const titleText = status === 'PARTIALLY_ALLOTTED' ? 'Partial Allotment Saved' : status === 'WAITING' ? 'Added to Waiting List' : 'Allotment Confirmed';
  const badgeHtml = status === 'PARTIALLY_ALLOTTED'
    ? '<span class="badge badge-warn">PARTIAL + WAITING</span>'
    : status === 'WAITING'
      ? '<span class="badge badge-warn">WAITING LIST</span>'
      : '<span class="badge badge-ok">✓ ALLOTTED</span>';
  const waitBanner = w && (w.remaining_males > 0 || w.remaining_females > 0)
    ? `<div class="msg warn" style="margin-bottom:10px">Waiting List: <b>${w.remaining_males || 0} Boys</b>, <b>${w.remaining_females || 0} Girls</b> pending automatic allotment.</div>`
    : '';
  return `
    <div class="panel">
      <div class="panel-head">
        <h2 class="panel-title">${titleText}</h2>
        ${badgeHtml}
      </div>
      ${waitBanner}
      <p class="hint" style="margin-bottom:10px">
        <b>${esc(b.team || b.name)}</b> · ${esc(b.name)} (${esc(b.email || "Email unavailable")})
      </p>
      <p class="hint" style="margin-top:-6px;margin-bottom:10px">Registered Email: <code>${esc(b.email)}</code></p>
      <div class="stats-grid" style="margin-bottom:12px">
        <div class="stat"><span class="stat-ico">${ICONS.users}</span><b>${(b.males || 0) + (b.females || 0)}</b><small>Total</small></div>
        <div class="stat"><span class="stat-ico">${ICONS.male}</span><b>${b.males || 0}</b><small>Males</small></div>
        <div class="stat"><span class="stat-ico">${ICONS.female}</span><b>${b.females || 0}</b><small>Females</small></div>
      </div>
      <div class="room-hero-list">
        ${rooms
      .map(
        (r) => `<div class="room-hero-card">
              <div>
                <div class="room-hero-num">Room ${esc(r.room)}</div>
                <div class="room-hero-pass">PW: ${esc(r.password || '—')}</div>
              </div>
              <div class="room-hero-right">
                <div class="room-hero-hostel">${esc(r.hostel)}</div>
                <div class="room-hero-beds">${esc(r.type)} · ${r.mine} ${r.mine === 1 ? 'person' : 'people'}</div>
              </div>
            </div>`
      )
      .join('')}
      </div>
      ${members.length
      ? `<details style="margin-top:12px">
              <summary class="hint" style="cursor:pointer">Member-by-member breakdown (${members.length})</summary>
              <ul class="booking-list" style="margin-top:8px">
                ${members
        .map(
          (m) => `<li class="booking-item">
                      <div class="meta">
                        <b>${esc(m.member)}</b>
                        <div style="margin-top:4px;font-size:15px;font-weight:700;color:#fff">${esc(m.hostel)} · Room ${esc(m.room)}${m.password ? `<span class="pw-chip">PW: ${esc(m.password)}</span>` : ''}</div>
                      </div>
                    </li>`
        )
        .join('')}
              </ul>
            </details>`
      : ''
    }
      <details data-temporary-allocation-diagnostics style="margin-top:12px">
        <summary class="hint" style="cursor:pointer">Performance diagnostics</summary>
        <div id="allocationDiagnosticsValues" style="margin-top:8px">Timing unavailable</div>
      </details>
      <button id="nextGroupBtn" class="btn btn-primary" type="button" style="margin-top:14px;width:100%;font-size:15px;padding:13px">
        ${ICONS.bed} <span>Next Allotment</span>
      </button>
    </div>
  `;
}

function renderLiveGenderBlock(label, cls, iconSvg, rooms) {
  if (!rooms || !rooms.length) return '';
  const totalPersons = rooms.reduce((acc, r) => acc + (Number(r.mine ?? r.persons) || 0), 0);
  const byHostel = new Map();
  for (const r of rooms) {
    const h = r.hostel || 'Hostel';
    if (!byHostel.has(h)) byHostel.set(h, []);
    byHostel.get(h).push(r);
  }
  let html = `
    <section class="live-gender-block">
      <h2 class="live-gender-pill ${cls}">${iconSvg} <span>${esc(label)} — ${totalPersons} ${totalPersons === 1 ? 'PERSON' : 'PERSONS'}</span></h2>
  `;
  for (const [hostel, list] of byHostel.entries()) {
    html += `
      <div class="live-hostel-card">
        <div class="live-hostel-head">${ICONS.hostel} <span>${esc(hostel)}</span></div>
        <table class="live-room-table">
          <thead>
            <tr>
              <th>ROOM</th>
              <th>TOTAL PEOPLE</th>
              <th>ROOM PASSWORD</th>
            </tr>
          </thead>
          <tbody>
    `;
    for (const rm of list) {
      const cnt = rm.mine ?? rm.persons ?? 0;
      html += `
        <tr>
          <td><div class="live-room-cell">${ICONS.bed} <span>Room ${esc(rm.room)}</span></div></td>
          <td class="live-people-cell">${esc(cnt)}</td>
          <td class="live-pw-cell"><span class="live-pw-badge">${esc(rm.password || '—')}</span></td>
        </tr>
      `;
    }
    html += `</tbody></table></div>`;
  }
  html += `</section>`;
  return html;
}

function openLiveViewModal({ teamName, participantName, paymentId, email, rooms }) {
  const list = rooms || [];
  const boysRooms = [];
  const girlsRooms = [];
  const otherRooms = [];
  for (const r of list) {
    const t = String(r.type || '').trim().toLowerCase();
    if (t === 'girls' || t === 'female') girlsRooms.push(r);
    else if (t === 'boys' || t === 'male') boysRooms.push(r);
    else otherRooms.push(r);
  }
  const countPersons = (arr) => arr.reduce((acc, r) => acc + (Number(r.mine ?? r.persons) || 0), 0);
  const totalBoys = countPersons(boysRooms);
  const totalGirls = countPersons(girlsRooms);
  const totalParticipants = totalBoys + totalGirls + countPersons(otherRooms);

  const body = $('#liveViewBody');
  body.innerHTML = `
    <div class="live-panel-wrap">
      <div class="live-top-tab">ALLOTMENT SUCCESSFUL</div>
      <div class="live-panel">
        <div class="live-summary-bar">
          <h1 class="live-team-name">${esc(teamName || 'Guest Group')}</h1>
          ${participantName && participantName !== teamName ? `<div style="font-size:13px;color:var(--text-secondary)">${esc(participantName)}</div>` : ''}
          <div style="font-size:12px;color:var(--text-secondary);overflow-wrap:anywhere">Registered Email: <code>${esc(email || '—')}</code></div>
          <div class="live-counts-row">
            <div class="live-stat-item">
              <div class="live-stat-top">${ICONS.users} <span>${esc(totalParticipants)}</span></div>
              <div class="live-stat-label">Participants</div>
            </div>
            <div class="live-stat-item">
              <div class="live-stat-top">${ICONS.male} <span>${esc(totalBoys)}</span></div>
              <div class="live-stat-label">Boys</div>
            </div>
            <div class="live-stat-item">
              <div class="live-stat-top">${ICONS.female} <span>${esc(totalGirls)}</span></div>
              <div class="live-stat-label">Girls</div>
            </div>
          </div>
        </div>
        ${renderLiveGenderBlock('BOYS', 'boys', ICONS.male, boysRooms)}
        ${renderLiveGenderBlock('GIRLS', 'girls', ICONS.female, girlsRooms)}
        ${otherRooms.length ? renderLiveGenderBlock('ROOMS', 'boys', ICONS.bed, otherRooms) : ''}
        <div class="live-photo-wrap">
          <div class="live-photo-banner">
            ${ICONS.camera}
            <span>Please take a photo of your allotment details.</span>
          </div>
        </div>
      </div>
    </div>
  `;
  $('#liveViewModal').classList.remove('hidden');
}

function render() {
  const root = $('#appView');
  const resetBtn = $('#resetBtn');
  if (leader || lastAllotment) resetBtn.classList.remove('hidden');
  else resetBtn.classList.add('hidden');

  if (lastAllotment) {
    root.innerHTML = renderRoomsResult(lastAllotment);
    $('#nextGroupBtn').addEventListener('click', handleNextAllotment);
    return;
  }

  if (!leader) {
    root.innerHTML = `
      <div class="hero">
        <p class="eyebrow">Techfest 30th Edition · Hospitality</p>
        <h1>Scan Leader QR or Enter Email</h1>
        <p class="lede">
          Scan the group leader's emailed QR code. If the QR doesn't scan, enter their registered email.
        </p>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">1. Identify Leader</h2>
        </div>
        <form id="leaderForm" class="stack" style="margin-top:10px">
          <button id="scanLeaderBtn" class="btn btn-outline-cyan" type="button" style="width:100%">
            ${ICONS.qr} <span>Scan Leader QR</span>
          </button>
          <p class="hint" style="text-align:center">or enter Registered Email</p>
          <div class="row">
            <div class="input-wrap">
              <span class="input-icon">${ICONS.mail}</span>
              <input id="leaderQuery" class="input with-icon" placeholder="leader@email.com" autocomplete="off" />
            </div>
            <button class="btn btn-primary" type="submit">Add</button>
          </div>
          <p id="leaderMsg" class="msg hidden"></p>
        </form>
      </div>
    `;

    $('#scanLeaderBtn').addEventListener('click', () =>
      openScanner('Scan Leader QR', async (code) => {
        try {
          await lookupLeader(code, { intentionalScan: true });
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );

    $('#leaderForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = $('#leaderQuery').value.trim();
      if (!q) return;
      const msg = $('#leaderMsg');
      msg.classList.add('hidden');
      try {
        await lookupLeader(q);
      } catch (err) {
        msg.textContent = err.message;
        msg.className = 'msg error';
      }
    });
    return;
  }

  const b = leader.booking;
  if (leader.waiting_summary) updateWaitingBanner(leader.waiting_summary);
  const wEntry = leader.waiting;
  const hasActiveWait = Boolean(wEntry && (wEntry.remaining_males > 0 || wEntry.remaining_females > 0));
  const blocked = Boolean(b.locked || leader.allotted || hasActiveWait);
  const totals = computeTotals();
  const existingMerged = b.merged_members || [];

  root.innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <h2 class="panel-title">${esc(b.team || b.name)}</h2>
        ${b.locked
      ? '<span class="badge badge-err">LOCKED QR</span>'
      : hasActiveWait
        ? `<span class="badge badge-warn">${leader.allotted ? 'PARTIAL + WAITING' : 'WAITING LIST'}</span>`
        : leader.allotted
          ? '<span class="badge badge-warn">ALREADY ALLOTTED</span>'
          : '<span class="badge badge-ok">✓ LEADER READY</span>'
    }
      </div>
      <p class="hint">
        Leader: ${esc(b.name)} &nbsp;|&nbsp; ${esc(b.email || 'no email')} &nbsp;|&nbsp; <code>${esc(b.email)}</code>
      </p>

      <div class="stats-grid">
        <div class="stat"><span class="stat-ico">${ICONS.users}</span><b>${totals.total}</b><small>Total</small></div>
        <div class="stat"><span class="stat-ico">${ICONS.male}</span><b>${totals.males}</b><small>Males</small></div>
        <div class="stat"><span class="stat-ico">${ICONS.female}</span><b>${totals.females}</b><small>Females</small></div>
      </div>

      ${b.locked
      ? `<div class="locked-box">
              <h3>${leader.allotted ? 'Already Booked &amp; Allotted with Leader' : 'Already Merged with Leader'}</h3>
              <p>This QR is already booked under <b>${esc(b.merged_into?.name)}</b> (<code>${esc(b.merged_into?.email)}</code>).${leader.allotted
        ? ` Allotted across ${(leader.rooms || []).length} ${(leader.rooms || []).length === 1 ? 'room' : 'rooms'}.`
        : ' Scan the primary leader instead.'
      }</p>
            </div>`
      : ''
    }

      ${!b.locked && hasActiveWait
      ? `<div class="msg warn" style="margin-top:10px">${leader.allotted ? `Partially allotted (${(leader.rooms || []).length} ${(leader.rooms || []).length === 1 ? 'room' : 'rooms'}) · ` : ''}Waiting List: <b>${wEntry.remaining_males} Boys</b>, <b>${wEntry.remaining_females} Girls</b> pending automatic allotment.</div>`
      : !b.locked && leader.allotted
        ? `<div class="msg warn" style="margin-top:10px">Already allotted across ${(leader.rooms || []).length} ${(leader.rooms || []).length === 1 ? 'room' : 'rooms'}.</div>`
        : ''
    }

      ${leader.allotted
      ? `<button id="viewAllottedLiveBtn" class="btn btn-primary" type="button" style="width:100%;margin-top:10px">
              ${ICONS.eye} <span>View Allotment</span>
            </button>`
      : ''
    }
    </div>

    ${!blocked
      ? `
        <div class="panel">
          <div class="panel-head">
            <h2 class="panel-title">${ICONS.userPlus} <span>2. Add Another Group to Merge (Optional)</span></h2>
          </div>
          <p class="hint" style="margin-bottom:10px">Scan or enter another group's QR/email to combine their people with this group and allot all rooms together.</p>
          <form id="memberForm" class="stack">
            <button id="scanMemberBtn" class="btn btn-outline-cyan" type="button" style="width:100%">
              ${ICONS.qr} <span>Scan Friend Group QR</span>
            </button>
            <p class="hint" style="text-align:center">or add group via Registered Email</p>
            <div class="row">
              <div class="input-wrap">
                <span class="input-icon">${ICONS.mail}</span>
                <input id="memberQuery" class="input with-icon" placeholder="friend@email.com" autocomplete="off" />
              </div>
              <button class="btn" type="submit">Add</button>
            </div>
            <p id="memberMsg" class="msg hidden"></p>
          </form>

          <ul class="booking-list" style="margin-top:12px">
            <li class="booking-item">
              <div class="meta">
                <b>${esc(b.team || b.name)} <span class="badge badge-ok">Primary</span></b>
                <small>${esc(b.email || "Email unavailable")} · ${b.own_males + b.own_females} ppl (${b.own_males}M / ${b.own_females}F)</small>
              </div>
            </li>
            ${existingMerged
        .map(
          (m) => `<li class="booking-item">
                  <div class="meta">
                    <b>${esc(m.team || m.name)} <span class="badge badge-ok">Pre-merged</span></b>
                    <small>${esc(m.email || "Email unavailable")} · ${m.males + m.females} ppl (${m.males}M / ${m.females}F)</small>
                  </div>
                </li>`
        )
        .join('')}
            ${pendingMembers
        .map(
          (m, idx) => `<li class="booking-item">
                  <div class="meta">
                    <b>${esc(m.team || m.name)}</b>
                    <small>${esc(m.email || "Email unavailable")} · ${m.own_males + m.own_females} ppl (${m.own_males}M / ${m.own_females}F)</small>
                  </div>
                  <button class="btn btn-danger btn-sm" data-remove-idx="${idx}" type="button">Remove</button>
                </li>`
        )
        .join('')}
          </ul>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2 class="panel-title">${ICONS.clip} <span>3. Confirm Allotment</span></h2>
          </div>
          <div class="stack" style="margin-top:10px">
            <div class="input-wrap">
              <span class="input-icon">${ICONS.pencil}</span>
              <input id="allotNote" class="input with-icon" placeholder="Optional desk note" />
            </div>
            <button id="confirmAllotBtn" class="btn btn-ok" type="button" style="width:100%" ${waitingSummary.paused ? 'disabled' : ''}>
              ${ICONS.bed} <span>${waitingSummary.paused ? 'Paused — Clearing Waiting List' : `Confirm &amp; Allot Rooms (${totals.total} ${totals.total === 1 ? 'Person' : 'People'}) →`}</span>
            </button>
          </div>
        </div>
        `
      : ''
    }
  `;

  if (leader.allotted && $('#viewAllottedLiveBtn')) {
    $('#viewAllottedLiveBtn').addEventListener('click', async () => {
      const paymentId = b.payment_id;
      const generation = leaderLookupGeneration;
      const teamName = b.locked ? (b.merged_into?.name || b.team || b.name) : (b.team || b.name);
      openLiveViewModal({ teamName, participantName: b.name, paymentId, email: b.email, rooms: leader.rooms || [] });
      await publishExistingAllotment(b.email, paymentId, generation, true);
    });
  }

  if (!blocked) {
    $('#scanMemberBtn').addEventListener('click', () =>
      openScanner('Scan Friend Group QR', async (code) => {
        try {
          await addGroupMember(code);
        } catch (err) {
          toast(err.message, 'error');
        }
      })
    );

    $('#memberForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = $('#memberQuery').value.trim();
      if (!q) return;
      const msg = $('#memberMsg');
      msg.classList.add('hidden');
      try {
        await addGroupMember(q);
      } catch (err) {
        msg.textContent = err.message;
        msg.className = 'msg error';
      }
    });

    root.querySelectorAll('[data-remove-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-remove-idx'), 10);
        pendingMembers.splice(idx, 1);
        loadWaitingSummary();
        setInterval(() => {
          if (!document.hidden) loadWaitingSummary();
        }, 4000);
        render();
      });
    });

    $('#confirmAllotBtn').addEventListener('click', confirmAllotment);
  }
}

/* ------------------------------- QR scanner ------------------------------- */

function stopScanner() {
  clearInterval(scanTimer);
  scanTimer = null;
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
  }
  $('#scanner').classList.add('hidden');
}

async function openScanner(title, onCode) {
  const modal = $('#scanner');
  const video = $('#scannerVideo');
  const msg = $('#scannerMsg');
  $('#scannerTitle').textContent = title || 'Scan QR';
  modal.classList.remove('hidden');
  msg.textContent = 'Starting camera...';

  if (!('BarcodeDetector' in window)) {
    msg.textContent = 'Camera QR detection is not supported here. Enter registered email manually.';
    return;
  }

  try {
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'environment',
        width: { ideal: 1280 },
        height: { ideal: 720 },
        advanced: [{ focusMode: 'continuous' }]
      },
      audio: false
    });
    video.srcObject = scanStream;
    await video.play();
    msg.textContent = 'Hold the QR inside the frame.';

    let detecting = false;
    let scanAccepted = false;
    scanTimer = setInterval(async () => {
      if (detecting || scanAccepted || video.readyState < 2) return;
      detecting = true;
      try {
        const codes = await detector.detect(video);
        if (codes.length && codes[0].rawValue) {
          scanAccepted = true;
          const raw = codes[0].rawValue.trim();
          stopScanner();
          toast('QR scanned — loading details...', 'info');
          onCode(raw);
        }
      } catch {
        /* ignore frame errors */
      } finally {
        detecting = false;
      }
    }, 70);
  } catch (err) {
    msg.textContent = `Camera unavailable: ${err.message}. Enter registered email manually.`;
  }
}

$('#closeScanner').addEventListener('click', stopScanner);
$('#resetBtn').addEventListener('click', resetAll);

$('#serverBtn').addEventListener('click', () => {
  $('#serverUrlInput').value = webApiBase();
  $('#serverModal').classList.remove('hidden');
});
$('#closeServerModal').addEventListener('click', () => {
  $('#serverModal').classList.add('hidden');
});
$('#serverForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const val = $('#serverUrlInput').value.trim().replace(/\/+$/, '');
  if (val) {
    localStorage.setItem(WEB_URL_KEY, val);
    $('#serverModal').classList.add('hidden');
    toast('Website server URL saved.', 'ok');
  }
});

/* ----------------------------- Allotted Logs ------------------------------ */

let logsCache = [];
let logsSearchQuery = '';
let logsHostelFilter = '';
let roomsCache = [];
let editingAllotment = null;
let editingAssignments = [];

let waitingSummary = { boys_waiting: 0, girls_waiting: 0, total_waiting: 0, waiting_groups: 0, paused: false };
let waitingEntriesCache = [];

function updateWaitingBanner(summary) {
  if (!summary) return;
  waitingSummary = summary;
  const paused = Boolean(summary.paused);
  const banner = $('#waitingGlobalBanner');
  const countEl = $('#waitingTabCount');
  if (countEl) countEl.textContent = summary.total_waiting > 0 ? `(${summary.total_waiting})` : '';
  if (banner) {
    if (paused) {
      banner.classList.remove('hidden');
      banner.innerHTML = `<b>New allotments paused. Clearing priority waiting list.</b><br><small>Status: Paused · Boys Waiting: ${summary.boys_waiting} · Girls Waiting: ${summary.girls_waiting} · Total: ${summary.total_waiting} (${summary.waiting_groups} ${summary.waiting_groups === 1 ? 'group' : 'groups'})</small>`;
    } else {
      banner.classList.add('hidden');
    }
  }
  const cBtn = $('#confirmAllotBtn');
  if (cBtn && !allotting) {
    cBtn.disabled = paused;
    if (paused) cBtn.innerHTML = `${ICONS.bed} <span>Paused — Clearing Waiting List</span>`;
  }
}

async function loadWaitingSummary() {
  if (!operatorToken || !webApiBase()) return;
  try {
    const res = await webApi('/api/stats');
    if (res?.waiting) updateWaitingBanner(res.waiting);
  } catch { /* ignore background poll error */ }
}

async function loadWaitingView() {
  const box = $('#waitingView');
  box.innerHTML = `<div class="panel"><p class="hint">Loading waiting list...</p></div>`;
  try {
    const res = await webApi('/api/waiting-list');
    const s = res.summary || waitingSummary;
    updateWaitingBanner(s);
    waitingEntriesCache = res.entries || [];
    box.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Priority Waiting List</h2>
          <span class="badge ${s.paused ? 'badge-warn' : 'badge-ok'}">${s.paused ? 'PAUSED' : 'ACTIVE'}</span>
        </div>
        <div class="stats-grid" style="margin-bottom:10px">
          <div class="stat"><b>${s.boys_waiting}</b><small>Boys Waiting</small></div>
          <div class="stat"><b>${s.girls_waiting}</b><small>Girls Waiting</small></div>
          <div class="stat"><b>${s.total_waiting}</b><small>Total (${s.waiting_groups} grp)</small></div>
        </div>
        ${s.paused ? '<div class="msg warn" style="margin-bottom:10px">New allotments paused. Clearing priority waiting list.</div>' : ''}
        <button id="refreshWaitingBtn" class="btn" type="button" style="width:100%">Refresh Waiting List</button>
      </div>
      ${!waitingEntriesCache.length
        ? `<div class="panel"><p class="hint">No groups currently waiting.</p></div>`
        : `<div class="stack">${waitingEntriesCache.map((e) => {
          const origTotal = (e.original_males || 0) + (e.original_females || 0);
          const ts = e.created_at ? new Date(e.created_at).toLocaleString() : '';
          const roomsHtml = (e.rooms || []).map((r) =>
            `<span class="room-chip">${ICONS.bed} <b>${esc(r.hostel)} – Room ${esc(r.room)}</b> (${r.mine} ${r.mine === 1 ? 'person' : 'people'})</span>`
          ).join('');
          return `<div class="log-card">
                <div class="log-card-top">
                  <div>
                    <div class="log-group-name">${esc(e.team_name || e.leader_name)}</div>
                    <div class="log-sub">${esc(e.leader_name)} · ${esc(e.leader_email || 'no email')}</div>
                    <div class="log-sub">Size: ${origTotal} (${e.original_males}M/${e.original_females}F) · Allotted: ${e.allotted_males}M/${e.allotted_females}F · <b>Pending: ${e.remaining_males}M/${e.remaining_females}F</b></div>
                    <div class="log-sub">Since: ${esc(ts)}</div>
                  </div>
                  <span class="badge badge-warn">${esc(e.status)}</span>
                </div>
                ${roomsHtml ? `<div class="log-rooms-row">${roomsHtml}</div>` : ''}
              </div>`;
        }).join('')}</div>`
      }
    `;
    $('#refreshWaitingBtn').addEventListener('click', loadWaitingView);
  } catch (err) {
    box.innerHTML = `<div class="panel"><p class="msg error">${esc(err.message)}</p></div>`;
  }
}

function switchTab(tab) {
  const isAllot = tab === 'allot';
  const isWait = tab === 'waiting';
  const isLogs = tab === 'logs';
  $('#appView').classList.toggle('hidden', !isAllot);
  $('#waitingView').classList.toggle('hidden', !isWait);
  $('#logsView').classList.toggle('hidden', !isLogs);
  $('#tabAllotBtn').classList.toggle('active', isAllot);
  $('#tabWaitingBtn').classList.toggle('active', isWait);
  $('#tabLogsBtn').classList.toggle('active', isLogs);
  if (isWait) loadWaitingView();
  if (isLogs) loadAppLogs();
}

let logsEtag = '';
async function loadAppLogs() {
  const box = $('#logsView');
  if (logsCache.length) {
    renderLogsView();
  } else {
    box.innerHTML = `<div class="panel"><p class="hint">Loading allotted rooms...</p></div>`;
  }
  try {
    const base = webApiBase();
    const hdrs = {};
    if (operatorToken) hdrs.authorization = `Bearer ${operatorToken}`;
    if (logsEtag) hdrs['If-None-Match'] = logsEtag;
    const rawRes = await fetch(`${base}/api/allotments`, { headers: hdrs });
    if (rawRes.status === 304) return;
    if (rawRes.status === 401) {
      operatorToken = '';
      localStorage.removeItem(OP_TOKEN_KEY);
      openLoginModal();
      return;
    }
    const etag = rawRes.headers.get('ETag');
    if (etag) logsEtag = etag;
    const res = await rawRes.json();
    if (!rawRes.ok || res.ok === false) throw new Error(res.error || `Request failed (${rawRes.status})`);
    logsCache = res.allotments || [];
    renderLogsView();
  } catch (err) {
    if (logsCache.length) {
      toast(`Refresh failed: ${err.message}`, 'error');
      return;
    }
    box.innerHTML = `
      <div class="panel">
        <p class="msg error">${esc(err.message)}</p>
        <button id="retryLogsBtn" class="btn" type="button" style="margin-top:10px">Retry</button>
      </div>`;
    $('#retryLogsBtn')?.addEventListener('click', loadAppLogs);
  }
}

function renderLogsView() {
  const box = $('#logsView');
  const q = logsSearchQuery.trim().toLowerCase();
  const hostels = Array.from(
    new Set(logsCache.flatMap((a) => (a.rooms || []).map((r) => r.hostel)).filter(Boolean))
  ).sort();

  const list = logsCache.filter((a) => {
    if (logsHostelFilter && !(a.rooms || []).some((r) => r.hostel === logsHostelFilter)) {
      return false;
    }
    if (!q) return true;
    const roomsStr = (a.rooms || []).map((r) => `${r.hostel} ${r.room}`).join(' ');
    const hay = `${a.group_name} ${a.leader_name} ${a.email} ${a.payment_id} ${roomsStr}`.toLowerCase();
    return hay.includes(q);
  });

  box.innerHTML = `
    <div style="margin-bottom:12px">
      <h2 class="panel-title">${ICONS.clip} <span>Allotment Logs</span></h2>
      <p class="hint">Track and manage all room allotments</p>
    </div>

    <div class="stack" style="margin-bottom:12px">
      <div class="input-wrap">
        <span class="input-icon">${ICONS.search}</span>
        <input id="appLogSearch" class="input with-icon" placeholder="Search by group, leader, email..." value="${esc(logsSearchQuery)}" />
      </div>
      <div class="row">
        <select id="appHostelFilter" class="input" style="flex:1">
          <option value="">All Hostels</option>
          ${hostels.map((h) => `<option value="${esc(h)}" ${logsHostelFilter === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}
        </select>
        <button id="refreshLogsBtn" class="btn" type="button">Refresh</button>
      </div>
    </div>

    ${!list.length
      ? `<div class="panel"><p class="hint">${logsCache.length ? 'No matching groups.' : 'No rooms allotted yet.'}</p></div>`
      : `<div class="stack">
            ${list
        .map((a) => {
          const roomsHtml = (a.rooms || [])
            .map(
              (r) =>
                `<span class="room-chip">${ICONS.bed} <b>${esc(r.hostel)} – Room ${esc(r.room)}</b> (${r.mine} ${r.mine === 1 ? 'person' : 'people'})${r.password ? `<span class="pw-chip">PW: ${esc(r.password)}</span>` : ''}</span>`
            )
            .join('');
          const mergedStr = (a.merged_members || []).length
            ? `<div class="log-sub">+ ${a.merged_members.length} merged: ${a.merged_members.map((m) => esc(m.name)).join(', ')}</div>`
            : '';
          const ts = a.updated_at || a.allotted_at;
          const timeStr = ts ? new Date(ts).toLocaleString() : '';
          return `<div class="log-card">
                  <div class="log-card-top">
                    <div>
                      <div class="log-group-name">${esc(a.group_name)}</div>
                      <div class="log-sub">${esc(a.email || a.leader_name)}</div>
                      <div class="log-sub"><code>${esc(a.email)}</code> · ${a.total_people} ppl (${a.males}M / ${a.females}F)</div>
                      ${mergedStr}
                      ${a.note ? `<div class="log-sub">Note: ${esc(a.note)}</div>` : ''}
                    </div>
                    <span class="badge badge-ok">✓ Allotted</span>
                  </div>
                  <div class="log-rooms-row">${roomsHtml}</div>
                  <div class="log-foot">
                    <span class="log-sub">${esc(timeStr)}</span>
                    <button class="btn btn-sm" data-edit-pid="${esc(a.payment_id)}" type="button">Change Rooms</button>
                  </div>
                </div>`;
        })
        .join('')}
          </div>`
    }
  `;

  $('#appLogSearch').addEventListener('input', (e) => {
    logsSearchQuery = e.target.value;
    const pos = e.target.selectionStart;
    renderLogsView();
    const inp = $('#appLogSearch');
    inp.focus();
    inp.setSelectionRange(pos, pos);
  });
  $('#appHostelFilter').addEventListener('change', (e) => {
    logsHostelFilter = e.target.value;
    renderLogsView();
  });
  $('#refreshLogsBtn').addEventListener('click', loadAppLogs);
  box.querySelectorAll('[data-edit-pid]').forEach((btn) => {
    btn.addEventListener('click', () => openAppEditRooms(btn.getAttribute('data-edit-pid')));
  });
}

async function openAppEditRooms(pid) {
  const item = logsCache.find((a) => a.payment_id === pid);
  if (!item) return;
  editingAllotment = item;
  editingAssignments = (item.rooms || []).map((r) => ({
    hostel: r.hostel,
    room: normRoomId(r.room),
    type: r.type,
    beds: r.mine
  }));
  $('#editRoomsNote').value = item.note || '';
  $('#editRoomsErr').classList.add('hidden');
  $('#editRoomsSummary').innerHTML = `<b>${esc(item.group_name)}</b> (${esc(item.email || "Email unavailable")}) · Need <b>${item.males}M / ${item.females}F</b>`;
  $('#editRoomsModal').classList.remove('hidden');

  try {
    const res = await webApi('/api/rooms/available');
    roomsCache = res.rooms || [];
    renderAppEditState();
  } catch (err) {
    $('#editRoomsErr').textContent = err.message;
    $('#editRoomsErr').className = 'msg error';
  }
}

function renderAppEditState() {
  if (!editingAllotment) return;
  const heldMap = {};
  for (const r of editingAllotment.rooms || []) {
    heldMap[roomKey(r.hostel, r.room)] = r.mine;
  }
  const assignedMap = {};
  for (const a of editingAssignments) {
    const k = roomKey(a.hostel, a.room);
    assignedMap[k] = (assignedMap[k] || 0) + a.beds;
  }

  let boys = 0;
  let girls = 0;
  const listEl = $('#editRoomsList');
  listEl.innerHTML =
    editingAssignments
      .map((a, idx) => {
        if (a.type === 'Boys') boys += a.beds;
        else girls += a.beds;
        return `<div class="row" style="justify-content:space-between;background:var(--surface);border:1px solid var(--border-soft);padding:8px;border-radius:8px">
          <div style="flex:1"><b>${esc(a.hostel)} – ${esc(a.room)}</b> <small class="hint">(${esc(a.type)})</small></div>
          <input type="number" min="1" max="5" value="${a.beds}" data-assign-idx="${idx}" class="input" style="max-width:65px" />
          <button class="btn btn-danger btn-sm" data-assign-del="${idx}" type="button">Remove</button>
        </div>`;
      })
      .join('') || '<p class="hint">No rooms selected. Add one below.</p>';

  listEl.querySelectorAll('[data-assign-idx]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const idx = parseInt(inp.getAttribute('data-assign-idx'), 10);
      editingAssignments[idx].beds = Math.max(1, parseInt(inp.value, 10) || 1);
      renderAppEditState();
    });
  });
  listEl.querySelectorAll('[data-assign-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-assign-del'), 10);
      editingAssignments.splice(idx, 1);
      renderAppEditState();
    });
  });

  const match = boys === editingAllotment.males && girls === editingAllotment.females;
  const banner = $('#editRoomsBanner');
  banner.className = `msg ${match ? 'ok' : 'warn'}`;
  banner.textContent = `Assigned: ${boys}/${editingAllotment.males} Boys · ${girls}/${editingAllotment.females} Girls`;
  $('#saveEditRoomsBtn').disabled = !match;

  const hostels = [];
  const seenH = new Set();
  for (const r of roomsCache) {
    const key = roomKey(r.hostel, r.room);
    const effFree = r.free + (heldMap[key] || 0) - (assignedMap[key] || 0);
    if (effFree <= 0) continue;
    if (r.type === 'Boys' && editingAllotment.males === 0) continue;
    if (r.type === 'Girls' && editingAllotment.females === 0) continue;
    if (!seenH.has(r.hostel)) {
      seenH.add(r.hostel);
      hostels.push({ hostel: r.hostel, type: r.type });
    }
  }
  const hSel = $('#editHostelSelect');
  const prevH = hSel.value;
  hSel.innerHTML = hostels.length
    ? hostels.map((h) => `<option value="${esc(h.hostel)}">${esc(h.type)} · ${esc(h.hostel)}</option>`).join('')
    : '<option value="">No hostels</option>';
  if (prevH && seenH.has(prevH)) hSel.value = prevH;
  renderAppEditRoomsList(heldMap, assignedMap, boys, girls);
}

function renderAppEditRoomsList(heldMap, assignedMap, curBoys, curGirls) {
  if (!editingAllotment) return;
  if (!heldMap) {
    heldMap = {};
    for (const r of editingAllotment.rooms || []) heldMap[roomKey(r.hostel, r.room)] = r.mine;
    assignedMap = {};
    curBoys = 0;
    curGirls = 0;
    for (const a of editingAssignments) {
      const k = roomKey(a.hostel, a.room);
      assignedMap[k] = (assignedMap[k] || 0) + a.beds;
      if (a.type === 'Boys') curBoys += a.beds;
      else curGirls += a.beds;
    }
  }
  const chosenHostel = $('#editHostelSelect').value;
  const opts = [];
  for (const r of roomsCache) {
    if (r.hostel !== chosenHostel) continue;
    const key = roomKey(r.hostel, r.room);
    const effFree = r.free + (heldMap[key] || 0) - (assignedMap[key] || 0);
    if (effFree <= 0) continue;
    const pTag = r.priority === 2 ? ' [Fallback P2]' : '';
    opts.push(`<option value="${esc(key)}" data-free="${effFree}" data-type="${esc(r.type)}">Room ${esc(r.room)} (${effFree} free)${pTag}</option>`);
  }
  $('#editRoomSelect').innerHTML = opts.length ? opts.join('') : '<option value="">No free rooms</option>';
  syncAppEditDefaultBeds(curBoys, curGirls);
}

function syncAppEditDefaultBeds(curBoys, curGirls) {
  if (!editingAllotment) return;
  if (curBoys === undefined) {
    curBoys = editingAssignments.filter((a) => a.type === 'Boys').reduce((s, a) => s + a.beds, 0);
    curGirls = editingAssignments.filter((a) => a.type === 'Girls').reduce((s, a) => s + a.beds, 0);
  }
  const sel = $('#editRoomSelect');
  const opt = sel.options[sel.selectedIndex];
  if (!opt || !opt.value) return;
  const effFree = parseInt(opt.getAttribute('data-free') || '1', 10);
  const rtype = opt.getAttribute('data-type') || 'Boys';
  const rem = rtype === 'Boys' ? Math.max(1, editingAllotment.males - curBoys) : Math.max(1, editingAllotment.females - curGirls);
  $('#editRoomBeds').value = Math.min(effFree, rem);
}

$('#editHostelSelect').addEventListener('change', () => renderAppEditRoomsList());
$('#editRoomSelect').addEventListener('change', () => syncAppEditDefaultBeds());
$('#clearEditRoomsBtn').addEventListener('click', () => {
  editingAssignments = [];
  renderAppEditState();
});
$('#replaceEditRoomBtn').addEventListener('click', () => {
  const key = $('#editRoomSelect').value;
  if (!key || !editingAllotment) return;
  const [hostel, room] = splitRoomKey(key);
  const meta = roomsCache.find((r) => r.hostel === hostel && normRoomId(r.room) === room);
  if (!meta) return;
  const canonicalRoom = normRoomId(meta.room);
  const need = meta.type === 'Boys' ? editingAllotment.males : editingAllotment.females;
  const held = ((editingAllotment.rooms || []).find((r) => r.hostel === hostel && normRoomId(r.room) === canonicalRoom)?.mine) || 0;
  const beds = Math.min(meta.free + held, Math.max(1, need));
  editingAssignments = editingAssignments.filter((a) => a.type !== meta.type);
  editingAssignments.push({ hostel, room: canonicalRoom, type: meta.type, beds });
  renderAppEditState();
});

$('#closeEditRoomsModal').addEventListener('click', () => {
  $('#editRoomsModal').classList.add('hidden');
  editingAllotment = null;
});

$('#addEditRoomBtn').addEventListener('click', () => {
  const key = $('#editRoomSelect').value;
  if (!key) return;
  const [hostel, room] = splitRoomKey(key);
  const beds = Math.max(1, parseInt($('#editRoomBeds').value, 10) || 1);
  const meta = roomsCache.find((r) => r.hostel === hostel && normRoomId(r.room) === room);
  if (!meta) return;
  const canonicalRoom = normRoomId(meta.room);
  const existing = editingAssignments.find((a) => a.hostel === hostel && normRoomId(a.room) === canonicalRoom);
  if (existing) existing.beds += beds;
  else editingAssignments.push({ hostel, room: canonicalRoom, type: meta.type, beds });
  renderAppEditState();
});

$('#saveEditRoomsBtn').addEventListener('click', async () => {
  if (!editingAllotment) return;
  const btn = $('#saveEditRoomsBtn');
  const errEl = $('#editRoomsErr');
  errEl.classList.add('hidden');
  btn.disabled = true;
  try {
    await webApi(`/api/allotments/${encodeURIComponent(registeredEmail(editingAllotment.email))}/rooms`, {
      method: 'POST',
      body: {
        assignments: editingAssignments.map((a) => ({ hostel: a.hostel, room: normRoomId(a.room), beds: a.beds })),
        note: $('#editRoomsNote').value.trim()
      }
    });
    $('#editRoomsModal').classList.add('hidden');
    editingAllotment = null;
    toast('Rooms updated and synced!', 'ok');
    await loadAppLogs();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.className = 'msg error';
    btn.disabled = false;
  }
});

$('#tabAllotBtn').addEventListener('click', () => switchTab('allot'));
$('#tabWaitingBtn').addEventListener('click', () => switchTab('waiting'));
$('#tabLogsBtn').addEventListener('click', () => switchTab('logs'));

function openLoginModal() {
  $('#loginErr').classList.add('hidden');
  $('#deskPasswordInput').value = '';
  $('#loginModal').classList.remove('hidden');
}

$('#authBtn').addEventListener('click', async () => {
  if (operatorToken) {
    const label = operatorMeta?.counter_id ? `Counter ${String(operatorMeta.counter_id).padStart(2, '0')}` : 'Admin';
    if (confirm(`Sign out ${label} session on this device?`)) {
      try {
        await webApi('/api/app/desk-logout', { method: 'POST' });
      } catch {
        /* best-effort server revocation */
      }
      operatorToken = '';
      operatorMeta = null;
      localStorage.removeItem(OP_TOKEN_KEY);
      localStorage.removeItem(OP_META_KEY);
      updateCounterBadge();
      toast('Signed out.', 'info');
      openLoginModal();
    }
  } else {
    openLoginModal();
  }
});
$('#closeLoginModal').addEventListener('click', () => {
  $('#loginModal').classList.add('hidden');
});
$('#closeLiveViewModal').addEventListener('click', () => {
  $('#liveViewModal').classList.add('hidden');
});
$('#liveViewModal').addEventListener('click', (e) => {
  if (e.target === $('#liveViewModal')) $('#liveViewModal').classList.add('hidden');
});
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#loginSubmitBtn');
  const errEl = $('#loginErr');
  errEl.classList.add('hidden');
  btn.disabled = true;
  try {
    const account = $('#loginAccountSelect') ? $('#loginAccountSelect').value : 'admin';
    const res = await webApi('/api/app/desk-login', {
      method: 'POST',
      body: { account, password: $('#deskPasswordInput').value }
    });
    operatorToken = res.token;
    operatorMeta = { role: res.role, counter_id: res.counter_id, username: res.username };
    localStorage.setItem(OP_TOKEN_KEY, operatorToken);
    localStorage.setItem(OP_META_KEY, JSON.stringify(operatorMeta));
    updateCounterBadge();
    $('#loginModal').classList.add('hidden');
    toast(res.counter_id ? `Signed in to Counter ${String(res.counter_id).padStart(2, '0')}.` : 'Admin signed in.', 'ok');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.className = 'msg error';
  } finally {
    btn.disabled = false;
  }
});

updateCounterBadge();
if (!operatorToken) {
  openLoginModal();
} else {
  webApi('/api/app/me').then((me) => {
    if (me && me.ok) {
      operatorMeta = { role: me.role, counter_id: me.counter_id, username: me.username };
      localStorage.setItem(OP_META_KEY, JSON.stringify(operatorMeta));
      updateCounterBadge();
    }
  }).catch(() => { });
}

loadWaitingSummary();
setInterval(() => {
  if (!document.hidden) loadWaitingSummary();
}, 4000);
render();
