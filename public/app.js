const $ = (sel, root = document) => root.querySelector(sel);
const TOKEN_KEY = 'tf.token';
const API_BASE_KEY = 'tf.apiBase';

const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
// config.js supplies the hosted API; a device can still override it from the "Server" button.
const apiBase = () =>
  (localStorage.getItem(API_BASE_KEY) || window.__API_BASE__ || '').replace(/\/+$/, '');

let token = localStorage.getItem(TOKEN_KEY) || '';
let me = null;

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])
  );

/* --------------------------------- ui utils ------------------------------- */

function toast(text, kind = 'info') {
  const el = $('#toast');
  el.textContent = text;
  el.className = `toast ${kind}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 5200);
}

function showMsg(target, text, kind = 'error') {
  const el = typeof target === 'string' ? $(target) : target;
  if (!el) return;
  el.textContent = text;
  el.className = `msg ${kind}`;
}

function hideMsg(target) {
  const el = typeof target === 'string' ? $(target) : target;
  if (el) el.classList.add('hidden');
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response */
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ---------------------------------- views --------------------------------- */

function showLogin() {
  $('#loginView').classList.remove('hidden');
  $('#appView').classList.add('hidden');
  $('#appView').innerHTML = '';
  $('#signOut').classList.add('hidden');
}

function showApp() {
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  $('#signOut').classList.remove('hidden');
}

async function loadSession() {
  me = await api('/api/me');
  renderDashboard();
}

function signOut() {
  token = '';
  me = null;
  localStorage.removeItem(TOKEN_KEY);
  showLogin();
  hideMsg('#loginMsg');
}

/* --------------------------------- roster --------------------------------- */

function roster(group) {
  const rows = [
    { name: group.leader, note: 'Leader · paid for the booking', initials: group.leader },
    ...group.members.map((m) => ({
      name: m.name,
      note: m.guest ? 'Joined with the group code' : 'Joined from the guest list',
      initials: m.name
    }))
  ];
  return `<ul class="roster">${rows
    .map(
      (row) => `<li>
        <span class="avatar">${esc((row.initials || '?').trim().slice(0, 1).toUpperCase())}</span>
        <span class="who"><b>${esc(row.name)}</b><small>${esc(row.note)}</small></span>
      </li>`
    )
    .join('')}</ul>`;
}

function seatMeter(group) {
  const used = group.members.length + 1;
  const pct = Math.min(100, Math.round((used / Math.max(1, group.capacity)) * 100));
  return `<div class="seatbar">
      <span>${used} of ${group.capacity} seats used · ${group.seatsLeft} ${
        group.seatsLeft === 1 ? 'seat' : 'seats'
      } free</span>
      <div class="meter"><i style="width:${pct}%"></i></div>
    </div>`;
}

/* ------------------------------- dashboard -------------------------------- */

function passCard(pass, membership) {
  if (membership) {
    return `<article class="card card-qr">
      <h2 class="card-title">Your group pass</h2>
      <p class="group-owner">
        Entering with <b>${esc(membership.leader)}</b>'s booking${
          membership.team ? ` · ${esc(membership.team)}` : ''
        }
      </p>
      ${
        membership.qr
          ? `<div class="qr-frame"><img alt="Group QR for ${esc(membership.code)}" src="${membership.qr}" /></div>`
          : ''
      }
      <p class="mono center small">${esc(membership.code)}</p>
      <p class="muted center small">Scan this QR at the gate — it is your group's pass.</p>
      ${seatMeter(membership)}
      ${roster(membership)}
      <p class="lock-note">
        Your own booking QR is locked while you are in this group. Only the leader's QR is scanned.
      </p>
    </article>`;
  }

  return `<article class="card card-qr">
    <h2 class="card-title">Your gate pass</h2>
    ${
      pass.generated
        ? `<div class="qr-frame"><img alt="Entry QR code for ${esc(pass.payload)}" src="${pass.svg}" /></div>
           <p class="mono center small">${esc(pass.payload)}</p>
           <p class="muted center small">
             Permanent QR — show this at the gate.${
               pass.source === 'local' ? ' Saved on the server only; the sheet is not updated.' : ''
             }
           </p>`
        : `<div class="qr-empty">
             <p>No QR yet. Generate it once — the code never changes, so the same QR works all weekend.</p>
             <button class="btn btn-primary" id="generateBtn" type="button">Generate QR pass</button>
             <p class="hint">Generating marks <b>QR Generated = Yes</b> on your sheet row.</p>
           </div>`
    }
    <p id="passMsg" class="msg hidden"></p>
  </article>`;
}

function ownBookingCard(leaderGroup, membership) {
  if (membership) {
    const hasMembers = leaderGroup.members.length > 0;
    return `<article class="card">
      <h2 class="card-title">Your own booking</h2>
      <p class="muted small">
        <span class="mono">${esc(leaderGroup.code)}</span> is not used for entry — you are on
        <b>${esc(membership.leader)}</b>'s group pass.
      </p>
      <p class="badge-lock">QR locked to group</p>
      ${
        hasMembers
          ? `<p class="muted small">
               ${leaderGroup.members.length}
               ${leaderGroup.members.length === 1 ? 'friend' : 'friends'} joined your booking —
               they enter on the group QR above too.
             </p>
             ${roster(leaderGroup)}`
          : ''
      }
    </article>`;
  }

  return `<article class="card">
    <h2 class="card-title">Your group</h2>
    ${
      leaderGroup.qrGenerated
        ? `<div class="qr-mini"><img alt="Your group QR" src="${leaderGroup.qr}" /></div>
           <p class="mono center small">${esc(leaderGroup.code)}</p>
           <p class="muted center small">
             Friends scan this QR or type the code — everyone walks in on this one pass.
           </p>
           ${seatMeter(leaderGroup)}
           ${roster(leaderGroup)}`
        : `<p class="muted small">
             Generate your QR first, then share it. Up to ${leaderGroup.capacity}
             ${leaderGroup.capacity === 1 ? 'person' : 'people'} can enter on this booking.
           </p>`
    }
  </article>`;
}

function joinGroupCard() {
  return `<article class="card">
    <h2 class="card-title">Join a group</h2>
    <form class="stack" id="joinAnother">
      <label class="label" for="joinAnotherCode">Leader's QR / group code</label>
      <div class="row">
        <input id="joinAnotherCode" class="input" placeholder="pay_live_0010" autocomplete="off" />
        <button class="btn btn-scan" type="button" data-scan>Scan QR</button>
      </div>
      <button class="btn" type="submit">Join group</button>
      <p class="hint">
        The leader's QR must be generated first. Joining locks your own QR — you enter with the
        group's.
      </p>
      <p id="joinAnotherMsg" class="msg hidden"></p>
    </form>
  </article>`;
}

function renderDashboard() {
  const { user, pass, leaderGroup, membership } = me;
  showApp();

  $('#appView').innerHTML = `
    <div class="dash">
      <div class="dash-head">
        <div>
          <p class="eyebrow">${esc(user.ticket || 'Entry')} pass</p>
          <h1>${esc(user.name)}</h1>
          <p class="muted">
            ${
              membership
                ? `In ${esc(membership.leader)}'s group${membership.team ? ` · ${esc(membership.team)}` : ''}`
                : user.team
                  ? esc(user.team)
                  : 'Individual booking'
            } ·
            ${user.partySize} ${user.partySize === 1 ? 'person' : 'people'} on this booking
          </p>
        </div>
        <div class="pill">${esc(membership ? membership.code : pass.payload)}</div>
      </div>

      <div class="cards">
        ${passCard(pass, membership)}
        ${ownBookingCard(leaderGroup, membership)}
        ${membership ? '' : joinGroupCard()}
      </div>
    </div>
  `;

  $('#generateBtn')?.addEventListener('click', generatePass);

  $('#joinAnother')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const msg = $('#joinAnotherMsg');
    hideMsg(msg);
    try {
      const data = await api('/api/group/join', {
        method: 'POST',
        body: { code: $('#joinAnotherCode').value }
      });
      await loadSession();
      toast(
        data.ownPassLocked
          ? `Joined ${data.group.leader}'s group. Your own QR is now locked.`
          : `Joined ${data.group.leader}'s group.`,
        'ok'
      );
    } catch (err) {
      showMsg(msg, err.message, 'error');
    }
  });

  $('[data-scan]')?.addEventListener('click', () => {
    openScanner((text) => {
      $('#joinAnotherCode').value = text;
      $('#joinAnother')?.requestSubmit();
    });
  });
}

async function generatePass() {
  const btn = $('#generateBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Generating…';
  }
  try {
    const data = await api('/api/pass/generate', { method: 'POST' });
    await loadSession();
    if (data.warning) toast(data.warning, 'warn');
    else toast('QR generated and marked on the sheet.', 'ok');
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Generate QR pass';
    }
    showMsg('#passMsg', err.message, 'error');
  }
}

/* ---------------------------------- login --------------------------------- */

$('#loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const btn = event.currentTarget.querySelector('button');
  hideMsg('#loginMsg');
  btn.disabled = true;
  try {
    const data = await api('/api/login', { method: 'POST', body: { email: $('#loginEmail').value } });
    token = data.token;
    localStorage.setItem(TOKEN_KEY, token);
    await loadSession();
    toast(`Welcome, ${data.name}.`, 'ok');
  } catch (err) {
    showMsg('#loginMsg', err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

/* ------------------------------ guest joining ----------------------------- */

function renderJoinResult(group, member) {
  const el = $('#joinResult');
  el.classList.remove('hidden');
  el.innerHTML = `
    <p class="eyebrow">You are in</p>
    <p><b>${esc(member.name)}</b> joined ${esc(group.leader)}'s group${
      group.team ? ` · ${esc(group.team)}` : ''
    }.</p>
    ${seatMeter(group)}
    ${roster(group)}
    <p class="lock-note">
      Entry is on ${esc(group.leader)}'s QR — no separate pass, and this is the only QR for your
      group. Group code <span class="mono">${esc(group.code)}</span>.
    </p>
  `;
}

async function submitGuestJoin(event) {
  event.preventDefault();
  const btn = event.currentTarget.querySelector('button[type="submit"]');
  hideMsg('#joinMsg');
  btn.disabled = true;
  try {
    const data = await api('/api/group/join', {
      method: 'POST',
      body: {
        code: $('#joinCode').value,
        name: $('#joinName').value,
        email: $('#joinEmail').value
      }
    });
    renderJoinResult(data.group, data.member);
    toast('Group joined.', 'ok');
  } catch (err) {
    showMsg('#joinMsg', err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

$('#joinForm').addEventListener('submit', submitGuestJoin);
$('#scanBtn').addEventListener('click', () => {
  openScanner((text) => {
    $('#joinCode').value = text;
    const name = $('#joinName').value.trim();
    const email = $('#joinEmail').value.trim();
    if (name && email) $('#joinForm').requestSubmit();
    else toast('Scanned the group code — add your name and email to join.', 'info');
  });
});

$('#signOut').addEventListener('click', signOut);

/* --------------------------------- scanner -------------------------------- */

let scanStream = null;
let scanRaf = null;

function stopScanner() {
  if (scanRaf) cancelAnimationFrame(scanRaf);
  scanRaf = null;
  if (scanStream) scanStream.getTracks().forEach((track) => track.stop());
  scanStream = null;
  const video = $('#scannerVideo');
  if (video) video.srcObject = null;
  $('#scanner').classList.add('hidden');
}

async function openScanner(onCode) {
  const modal = $('#scanner');
  const video = $('#scannerVideo');
  const msg = $('#scannerMsg');
  modal.classList.remove('hidden');
  msg.textContent = 'Starting camera…';

  if (!('BarcodeDetector' in window)) {
    msg.textContent = 'This browser cannot scan QR codes. Type the group code instead.';
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    msg.textContent = 'No camera available here. Type the group code instead.';
    return;
  }

  try {
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false
    });
  } catch {
    msg.textContent = 'Camera permission was denied. Type the group code instead.';
    return;
  }

  video.srcObject = scanStream;
  await video.play();
  msg.textContent = "Hold the leader's QR inside the frame.";

  const detector = new BarcodeDetector({ formats: ['qr_code'] });

  const tick = async () => {
    if (!scanStream) return;
    try {
      const codes = await detector.detect(video);
      if (codes.length) {
        stopScanner();
        onCode(codes[0].rawValue || '');
        return;
      }
    } catch {
      /* keep scanning */
    }
    scanRaf = requestAnimationFrame(tick);
  };
  scanRaf = requestAnimationFrame(tick);
}

$('#closeScanner').addEventListener('click', stopScanner);
$('#scanner').addEventListener('click', (event) => {
  if (event.target === $('#scanner')) stopScanner();
});

/* ------------------------------ server setup ------------------------------ */

function openServerSetup(force) {
  $('#loginView').classList.remove('hidden');
  $('#appView').classList.add('hidden');
  $('#appView').innerHTML = '';
  $('#signOut').classList.add('hidden');
  $('#serverPanel').classList.remove('hidden');
  if (force) {
    $('#loginPanel').classList.add('hidden');
    $('#joinPanel').classList.add('hidden');
  }
  $('#serverUrl').value = apiBase();
}

function closeServerSetup() {
  $('#serverPanel').classList.add('hidden');
  $('#loginPanel').classList.remove('hidden');
  $('#joinPanel').classList.remove('hidden');
}

$('#serverForm')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const raw = $('#serverUrl').value.trim().replace(/\/+$/, '');
  hideMsg('#serverMsg');
  if (!/^https?:\/\/[^\s]+$/i.test(raw)) {
    showMsg(
      '#serverMsg',
      'Include http:// or https:// and the port, e.g. http://192.168.1.20:3000',
      'error'
    );
    return;
  }
  localStorage.setItem(API_BASE_KEY, raw);
  token = '';
  me = null;
  localStorage.removeItem(TOKEN_KEY);
  closeServerSetup();
  toast('Server saved.', 'ok');
  boot();
});

$('#serverBtn')?.addEventListener('click', () => openServerSetup(false));

/* ---------------------------------- boot ---------------------------------- */

async function boot() {
  if (isNative) {
    $('#serverBtn')?.classList.remove('hidden');
    $('#apkLink')?.classList.add('hidden');
  }
  if (!apiBase()) {
    openServerSetup(true);
    return;
  }
  if (!token) {
    showLogin();
    return;
  }
  try {
    await loadSession();
  } catch (err) {
    if (err.status === 401) {
      signOut();
    } else {
      showLogin();
      showMsg('#loginMsg', err.message, 'error');
    }
  }
}

boot();
