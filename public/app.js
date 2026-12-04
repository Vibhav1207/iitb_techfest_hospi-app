const $ = (sel, root = document) => root.querySelector(sel);
const WEB_URL_KEY = 'tf.webApiBase';

const webApiBase = () => {
  const saved = localStorage.getItem(WEB_URL_KEY);
  const raw = saved || window.__WEB_API_BASE__ || window.__API_BASE__ || '';
  return String(raw).replace(/\/+$/, '');
};

let leader = null; // { booking, allotted, rooms, members }
let pendingMembers = []; // array of booking objects added to group
let lastAllotment = null; // { booking, rooms, members }
let scanStream = null;
let scanTimer = null;

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])
  );

function toast(text, kind = 'info') {
  const el = $('#toast');
  el.textContent = text;
  el.className = `toast ${kind}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 4500);
}

async function webApi(path, { method = 'GET', body } = {}) {
  const base = webApiBase();
  if (!base) throw new Error('Website server URL is not configured. Tap "Server" at the top.');
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore non-JSON */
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
  leader = null;
  pendingMembers = [];
  lastAllotment = null;
  render();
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

async function lookupLeader(query) {
  const q = String(query || '').trim();
  if (!q) return;
  const res = await webApi('/api/app/lookup', { method: 'POST', body: { query: q } });
  leader = res;
  pendingMembers = [];
  lastAllotment = null;
  if (res.booking?.locked) {
    toast(`Locked QR: merged into ${res.booking.merged_into?.payment_id}`, 'error');
  } else if (res.allotted) {
    toast('This leader is already allotted rooms.', 'info');
  } else {
    toast(`Leader added: ${res.booking.name}`, 'ok');
  }
  render();
}

async function addGroupMember(query) {
  const q = String(query || '').trim();
  if (!q || !leader) return;
  const res = await webApi('/api/app/lookup', { method: 'POST', body: { query: q } });
  const m = res.booking;
  if (!m) throw new Error('Booking not found.');
  if (m.payment_id === leader.booking.payment_id) {
    throw new Error('This is already the group leader.');
  }
  if (pendingMembers.some((x) => x.payment_id === m.payment_id)) {
    throw new Error(`${m.name} (${m.payment_id}) is already added.`);
  }
  if ((leader.booking.merged_members || []).some((x) => x.payment_id === m.payment_id)) {
    throw new Error(`${m.name} (${m.payment_id}) is already in this group.`);
  }
  if (m.locked) {
    throw new Error(`${m.name} (${m.payment_id}) is already merged into ${m.merged_into?.payment_id}.`);
  }
  if (res.allotted) {
    throw new Error(`${m.name} (${m.payment_id}) is already allotted rooms.`);
  }
  pendingMembers.push(m);
  toast(`Added ${m.name} to group.`, 'ok');
  render();
}

async function confirmAllotment() {
  if (!leader) return;
  const btn = $('#confirmAllotBtn');
  if (btn) btn.disabled = true;
  const note = ($('#allotNote')?.value || '').trim();
  try {
    const res = await webApi('/api/app/allot', {
      method: 'POST',
      body: {
        leader: { payment_id: leader.booking.payment_id },
        members: pendingMembers.map((m) => ({ payment_id: m.payment_id })),
        note
      }
    });
    lastAllotment = res;
    toast('Rooms allotted and synced!', 'ok');
    render();
  } catch (err) {
    toast(err.message, 'error');
    if (btn) btn.disabled = false;
  }
}

function renderRoomsResult(data) {
  const b = data.booking;
  const rooms = data.rooms || [];
  const members = data.members || [];
  return `
    <div class="panel">
      <div class="row" style="justify-content:space-between">
        <h2 class="panel-title">Allotment Confirmed</h2>
        <span class="badge badge-ok">ALLOTTED</span>
      </div>
      <p class="hint">
        <b>${esc(b.team || b.name)}</b> · Leader: ${esc(b.name)} (${esc(b.email || b.payment_id)})
      </p>
      <div class="stats-grid">
        <div class="stat"><b>${(b.males || 0) + (b.females || 0)}</b><small>Total</small></div>
        <div class="stat"><b>${b.males || 0}</b><small>Males</small></div>
        <div class="stat"><b>${b.females || 0}</b><small>Females</small></div>
      </div>
      <ul class="booking-list">
        ${rooms
          .map(
            (r) => `<li class="booking-item">
              <div class="meta">
                <b>${esc(r.hostel)} — Room ${esc(r.room)} (${r.mine} ${r.mine === 1 ? 'bed' : 'beds'})</b>
                <small>${esc(r.type)}${r.password ? ` · Password: ${esc(r.password)}` : ''}</small>
              </div>
            </li>`
          )
          .join('')}
      </ul>
      ${
        members.length
          ? `<details style="margin-top:12px">
              <summary class="hint" style="cursor:pointer">Member-by-member room breakdown (${members.length})</summary>
              <ul class="booking-list" style="margin-top:8px">
                ${members
                  .map(
                    (m) => `<li class="booking-item">
                      <div class="meta">
                        <b>${esc(m.member)}</b>
                        <small>${esc(m.hostel)} · Room ${esc(m.room)}${m.password ? ` · pw: ${esc(m.password)}` : ''}</small>
                      </div>
                    </li>`
                  )
                  .join('')}
              </ul>
            </details>`
          : ''
      }
      <button id="nextGroupBtn" class="btn btn-primary" type="button" style="margin-top:14px;width:100%">
        Next Group / New Allotment
      </button>
    </div>
  `;
}

function render() {
  const root = $('#appView');
  const resetBtn = $('#resetBtn');
  if (leader || lastAllotment) resetBtn.classList.remove('hidden');
  else resetBtn.classList.add('hidden');

  if (lastAllotment) {
    root.innerHTML = renderRoomsResult(lastAllotment);
    $('#nextGroupBtn').addEventListener('click', resetAll);
    return;
  }

  if (!leader) {
    root.innerHTML = `
      <div class="hero">
        <p class="eyebrow">Accommodation Desk</p>
        <h1>Scan Leader QR<br />or Enter Email</h1>
        <p class="lede">
          Scan the group leader's emailed QR code. If the QR doesn't scan, enter their booking email or Payment ID.
        </p>
      </div>

      <div class="panel">
        <h2 class="panel-title">1. Identify Leader</h2>
        <form id="leaderForm" class="stack">
          <button id="scanLeaderBtn" class="btn btn-primary" type="button">Scan Leader QR</button>
          <label class="label" for="leaderQuery">Or enter Email / Payment ID</label>
          <div class="row">
            <input id="leaderQuery" class="input" placeholder="leader@email.com or pay_..." autocomplete="off" />
            <button class="btn" type="submit">Add</button>
          </div>
          <p id="leaderMsg" class="msg hidden"></p>
        </form>
      </div>
    `;

    $('#scanLeaderBtn').addEventListener('click', () =>
      openScanner('Scan Leader QR', async (code) => {
        try {
          await lookupLeader(code);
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

  // Leader is selected
  const b = leader.booking;
  const blocked = Boolean(b.locked || leader.allotted);
  const totals = computeTotals();
  const existingMerged = b.merged_members || [];

  root.innerHTML = `
    <div class="panel">
      <div class="row" style="justify-content:space-between">
        <h2 class="panel-title">${esc(b.team || b.name)}</h2>
        ${
          b.locked
            ? '<span class="badge badge-err">LOCKED QR</span>'
            : leader.allotted
              ? '<span class="badge badge-warn">ALREADY ALLOTTED</span>'
              : '<span class="badge badge-ok">LEADER READY</span>'
        }
      </div>
      <p class="hint">
        Leader: <b>${esc(b.name)}</b> · ${esc(b.email || 'no email')} · <code>${esc(b.payment_id)}</code>
      </p>

      <div class="stats-grid">
        <div class="stat"><b>${totals.total}</b><small>Total</small></div>
        <div class="stat"><b>${totals.males}</b><small>Males</small></div>
        <div class="stat"><b>${totals.females}</b><small>Females</small></div>
      </div>

      ${
        b.locked
          ? `<div class="locked-box">
              <h3>Locked QR</h3>
              <p>This booking is merged into <b>${esc(b.merged_into?.name)}</b> (<code>${esc(b.merged_into?.payment_id)}</code>). Scan the leader instead.</p>
            </div>`
          : ''
      }

      ${
        leader.allotted
          ? `<div class="msg warn" style="margin-top:10px">Already allotted rooms: ${(leader.rooms || [])
              .map((r) => `${esc(r.hostel)} ${esc(r.room)} (${r.mine})`)
              .join(', ')}</div>`
          : ''
      }
    </div>

    ${
      !blocked
        ? `
        <div class="panel">
          <h2 class="panel-title">2. Add Group Members (Optional)</h2>
          <form id="memberForm" class="stack">
            <button id="scanMemberBtn" class="btn" type="button">Scan Member QR</button>
            <label class="label" for="memberQuery">Or add via Email / Payment ID</label>
            <div class="row">
              <input id="memberQuery" class="input" placeholder="friend@email.com or pay_..." autocomplete="off" />
              <button class="btn" type="submit">Add</button>
            </div>
            <p id="memberMsg" class="msg hidden"></p>
          </form>

          <ul class="booking-list" style="margin-top:12px">
            <li class="booking-item">
              <div class="meta">
                <b>${esc(b.name)} <span class="badge badge-ok">Leader</span></b>
                <small>${esc(b.email || b.payment_id)} · ${b.own_males}M / ${b.own_females}F</small>
              </div>
            </li>
            ${existingMerged
              .map(
                (m) => `<li class="booking-item">
                  <div class="meta">
                    <b>${esc(m.name)} <span class="badge badge-ok">Pre-merged</span></b>
                    <small>${esc(m.payment_id)} · ${m.males}M / ${m.females}F</small>
                  </div>
                </li>`
              )
              .join('')}
            ${pendingMembers
              .map(
                (m, idx) => `<li class="booking-item">
                  <div class="meta">
                    <b>${esc(m.name)}</b>
                    <small>${esc(m.email || m.payment_id)} · ${m.own_males}M / ${m.own_females}F</small>
                  </div>
                  <button class="btn btn-danger btn-sm" data-remove-idx="${idx}" type="button">Remove</button>
                </li>`
              )
              .join('')}
          </ul>
        </div>

        <div class="panel">
          <h2 class="panel-title">3. Confirm Allotment</h2>
          <div class="stack">
            <input id="allotNote" class="input" placeholder="Optional desk note" />
            <button id="confirmAllotBtn" class="btn btn-ok" type="button">
              Confirm &amp; Allot Rooms (${totals.total} ${totals.total === 1 ? 'Person' : 'People'})
            </button>
          </div>
        </div>
        `
        : ''
    }
  `;

  if (!blocked) {
    $('#scanMemberBtn').addEventListener('click', () =>
      openScanner('Scan Group Member QR', async (code) => {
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
    msg.textContent = 'Camera QR detection is not supported here. Enter Email or Payment ID manually.';
    return;
  }

  try {
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false
    });
    video.srcObject = scanStream;
    await video.play();
    msg.textContent = 'Hold the QR inside the frame.';

    scanTimer = setInterval(async () => {
      if (video.readyState < 2) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length && codes[0].rawValue) {
          const raw = codes[0].rawValue.trim();
          stopScanner();
          onCode(raw);
        }
      } catch {
        /* ignore frame errors */
      }
    }, 300);
  } catch (err) {
    msg.textContent = `Camera unavailable: ${err.message}. Enter Email or Payment ID manually.`;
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

render();
