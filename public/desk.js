const $ = (sel, root = document) => root.querySelector(sel);
const apiBase = () => String(window.__API_BASE__ || '').replace(/\/+$/, '');

let scanStream = null;
let scanTimer = null;

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])
  );

async function api(path, body) {
  const res = await fetch(`${apiBase()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function renderResult(res) {
  const box = $('#deskResult');
  const d = res.data || {};

  if (d.status === 'LOCKED') {
    box.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between">
          <h2 class="panel-title">QR Rejected</h2>
          <span class="badge badge-err">LOCKED</span>
        </div>
        <div class="locked-box">
          <h3>Do Not Allot — Locked QR</h3>
          <p>${esc(d.error)}</p>
        </div>
      </div>`;
    return;
  }

  if (!d.group) {
    box.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between">
          <h2 class="panel-title">Invalid QR</h2>
          <span class="badge badge-err">${esc(d.status || 'ERROR')}</span>
        </div>
        <p class="msg error">${esc(d.error || 'Could not verify QR code.')}</p>
      </div>`;
    return;
  }

  const g = d.group;
  const already = d.status === 'ALREADY_ALLOTTED';

  box.innerHTML = `
    <div class="panel">
      <div class="row" style="justify-content:space-between">
        <h2 class="panel-title">${esc(g.leaderName)}</h2>
        <span class="badge ${already ? 'badge-warn' : 'badge-ok'}">${already ? 'ALREADY ALLOTTED' : 'VALID FOR ALLOTMENT'}</span>
      </div>
      <p class="hint">Leader Payment ID: <code>${esc(g.leaderPaymentId)}</code></p>

      <div class="stats-grid">
        <div class="stat"><b>${g.totalPeople}</b><small>Total Allot</small></div>
        <div class="stat"><b>${g.totalMales}</b><small>Males</small></div>
        <div class="stat"><b>${g.totalFemales}</b><small>Females</small></div>
      </div>

      <ul class="booking-list">
        ${g.bookings
          .map(
            (b) => `<li class="booking-item">
              <div class="meta">
                <b>${esc(b.name)} ${b.isLeader ? '(Leader)' : '(Merged)'}</b>
                <small>${esc(b.paymentId)} · ${b.partySize} ppl (${b.males}M / ${b.females}F)${b.team ? ` · ${esc(b.team)}` : ''}</small>
              </div>
            </li>`
          )
          .join('')}
      </ul>

      ${
        already
          ? `<p class="msg warn" style="margin-top:12px">${esc(d.error)}</p>`
          : `<div class="stack" style="margin-top:14px">
              <input id="deskNote" class="input" placeholder="Optional room / desk note" />
              <button id="confirmAllotBtn" class="btn btn-ok" type="button">
                Confirm Allotment (${g.totalPeople} ${g.totalPeople === 1 ? 'Person' : 'People'})
              </button>
              <p id="allotMsg" class="msg hidden"></p>
            </div>`
      }
    </div>`;

  const confirmBtn = $('#confirmAllotBtn');
  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      const deskNote = ($('#deskNote')?.value || '').trim();
      const allotRes = await api('/api/desk/allot', { code: g.leaderPaymentId, deskNote });
      if (!allotRes.ok) {
        const msgEl = $('#allotMsg');
        msgEl.textContent = allotRes.data?.error || 'Failed to allot.';
        msgEl.className = 'msg error';
        confirmBtn.disabled = false;
        return;
      }
      renderResult({
        ok: true,
        data: {
          accepted: false,
          status: 'ALREADY_ALLOTTED',
          error: `Allotted for ${allotRes.data.allotment.totalPeople} people at ${allotRes.data.allotment.at}.`,
          group: allotRes.data.group
        }
      });
    });
  }
}

async function checkCode(code) {
  const res = await api('/api/desk/scan', { code });
  renderResult(res);
}

$('#deskScanForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('#deskCodeInput').value.trim();
  if (code) checkCode(code);
});

function stopScanner() {
  clearInterval(scanTimer);
  scanTimer = null;
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
  }
  $('#scanner').classList.add('hidden');
}

$('#closeScanner').addEventListener('click', stopScanner);

$('#deskCamBtn').addEventListener('click', async () => {
  const modal = $('#scanner');
  const video = $('#scannerVideo');
  const msg = $('#scannerMsg');
  modal.classList.remove('hidden');
  msg.textContent = 'Starting camera...';

  if (!('BarcodeDetector' in window)) {
    msg.textContent = 'Camera QR detection not supported in this browser. Paste the Payment ID manually.';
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
    msg.textContent = 'Hold the guest QR inside the frame.';

    scanTimer = setInterval(async () => {
      if (video.readyState < 2) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length && codes[0].rawValue) {
          const raw = codes[0].rawValue.trim();
          stopScanner();
          $('#deskCodeInput').value = raw;
          checkCode(raw);
        }
      } catch {
        /* ignore */
      }
    }, 300);
  } catch (err) {
    msg.textContent = `Camera unavailable: ${err.message}`;
  }
});
