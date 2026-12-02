// Bas Hantu — mobile page. Static HTML string (no build step).
// Home: deadline -> verdict + trip list + fare. Expenses: monthly log.
// Profile selection and expense history live in localStorage only.

export default `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bas Hantu — T815 KK10 → Phileo</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0 auto; padding: 16px; max-width: 480px;
    font-family: system-ui, -apple-system, sans-serif;
    background: #0e1116; color: #e8eaed; min-height: 100vh;
  }
  h1 { font-size: 1.15rem; margin: 4px 0 2px; }
  h2 { font-size: 1rem; margin: 18px 0 8px; }
  .sub { color: #9aa0a6; font-size: .8rem; margin-bottom: 14px; }
  label { font-size: .8rem; color: #9aa0a6; display: block; margin: 10px 0 4px; }
  .row { display: flex; gap: 8px; }
  input[type=time], select {
    flex: 1; padding: 12px; font-size: 1rem; border-radius: 10px;
    border: 1px solid #2b3138; background: #161a20; color: #e8eaed;
  }
  button {
    padding: 12px 18px; font-size: 1rem; border-radius: 10px; border: none;
    background: #8ab4f8; color: #0e1116; font-weight: 600; cursor: pointer;
  }
  button:disabled { background: #2b3138; color: #9aa0a6; }
  button.ghostb {
    background: transparent; color: #9aa0a6; border: 1px solid #2b3138;
    padding: 8px 12px; font-size: .85rem; font-weight: 400;
  }
  #verdict { margin-top: 14px; padding: 16px; border-radius: 14px; display: none; }
  #verdict.wait { background: #12281a; border: 1px solid #1f6f3b; }
  #verdict.grab { background: #2a1a12; border: 1px solid #7a4a1f; }
  #verdict.info { background: #161a20; border: 1px solid #2b3138; }
  #verdict .v { font-size: 1.3rem; font-weight: 700; }
  #verdict.wait .v { color: #6fd38a; }
  #verdict.grab .v { color: #f0a35e; }
  #verdict .r { margin-top: 4px; font-size: .85rem; color: #c7cbd1; }
  #verdict .note { margin-top: 8px; font-size: .75rem; color: #9aa0a6; }
  .trip {
    margin-top: 10px; padding: 12px 14px; border-radius: 12px;
    background: #161a20; border: 1px solid #232830;
  }
  .t-top { display: flex; justify-content: space-between; align-items: baseline; }
  .t-time { font-size: 1.05rem; font-weight: 600; }
  .badge { font-size: .7rem; font-weight: 600; padding: 3px 8px; border-radius: 999px; }
  .badge.detected { background: #12281a; color: #6fd38a; }
  .badge.delayed { background: #2a2212; color: #e8c35e; }
  .badge.notdetected { background: #2a1212; color: #ee8080; }
  .badge.insufficient { background: #1c2027; color: #9aa0a6; }
  .t-detail { margin-top: 6px; font-size: .78rem; color: #9aa0a6; }
  .farecard {
    margin-top: 14px; padding: 14px; border-radius: 12px;
    background: #111827; border: 1px solid #1f4d3d;
  }
  .farecard .price { font-size: 1.6rem; font-weight: 700; color: #6fd38a; }
  .farecard .basis { font-size: .78rem; color: #9aa0a6; margin-top: 2px; }
  .farecard .saved { font-size: .78rem; color: #8ab4f8; margin-top: 2px; }
  .farecard .src { font-size: .68rem; color: #6b7280; margin-top: 6px; }
  .tabbar {
    position: fixed; bottom: 0; left: 0; right: 0; display: flex;
    background: #0a0d12; border-top: 1px solid #232830;
    max-width: 480px; margin: 0 auto;
  }
  .tab {
    flex: 1; text-align: center; padding: 10px 0 14px; font-size: .72rem;
    color: #9aa0a6; cursor: pointer; border-bottom: 2px solid transparent;
  }
  .tab.active { color: #8ab4f8; border-bottom-color: #8ab4f8; }
  #status { margin-top: 16px; font-size: .7rem; color: #6b7280; padding-bottom: 70px; }
  .err { color: #ee8080; }
  .exp { margin-top: 8px; padding: 10px 12px; border-radius: 10px;
    background: #161a20; border: 1px solid #232830; font-size: .8rem; }
  .exp .d { color: #9aa0a6; font-size: .7rem; }
  .exp .x { float: right; color: #9aa0a6; cursor: pointer; padding: 2px 6px; }
  .monthtotal { font-size: 1.4rem; font-weight: 700; color: #6fd38a; }
  .empty { color: #9aa0a6; font-size: .8rem; }
  dialog {
    background: #161a20; color: #e8eaed; border: 1px solid #2b3138;
    border-radius: 14px; padding: 18px; max-width: 320px; width: 90%;
  }
  dialog::backdrop { background: rgba(0,0,0,.6); }
  .dialog-actions { display: flex; gap: 8px; margin-top: 14px; }
  .dialog-actions button { flex: 1; padding: 10px; }
  button.warn { background: transparent; color: #ee8080; border: 1px solid #5b2525; }
  .recordbar { margin-top: 10px; display: none; }
  .recordbar .q { font-size: .8rem; color: #c7cbd1; }
</style>
</head>
<body>
  <div id="view-home">
    <h1>👻 Bas Hantu</h1>
    <div class="sub">T815 from KK10 (Kolej Kediaman Kesepuluh) to MRT Phileo Damansara</div>

    <label for="deadline">Need to arrive by</label>
    <div class="row">
      <input type="time" id="deadline" autocomplete="off">
      <button id="go" onclick="load()">Check</button>
    </div>

    <label for="profile">Fare profile</label>
    <select id="profile" onchange="loadFare()">
      <option value="standard">Standard (Touch 'n Go)</option>
      <option value="pelajar">Rapid Pelajar (student, 50%)</option>
      <option value="emas">Rapid Emas (senior, 50%)</option>
      <option value="mesra">Rapid Mesra (OKU, free)</option>
      <option value="my50">MY50 pass (RM0/trip)</option>
    </select>

    <div id="verdict"></div>
    <div id="trips"></div>

    <div id="farebox" class="farecard" style="display:none">
      <div class="price" id="f-price"></div>
      <div class="basis" id="f-basis"></div>
      <div class="saved" id="f-saved"></div>
      <div class="src" id="f-src"></div>
      <div class="recordbar" id="recordbar">
        <div class="q" id="record-q"></div>
        <div class="row" style="margin-top:6px">
          <button onclick="recordExpense(true)">Yes, record</button>
          <button class="ghostb" onclick="recordExpense(false)">No, skip</button>
        </div>
      </div>
    </div>

    <div id="status">Loading live data…</div>
  </div>

  <div id="view-expenses" style="display:none">
    <h1>My Expenses</h1>
    <div class="sub">This device only — never uploaded. <a href="#" onclick="resetAll();return false" style="color:#9aa0a6">Reset all local data</a></div>
    <div id="monthbox"></div>
    <h2>Records</h2>
    <div id="explist"></div>
  </div>

  <div class="tabbar">
    <div class="tab active" id="tab-home" onclick="showTab('home')">🏠 Home</div>
    <div class="tab" id="tab-expenses" onclick="showTab('expenses')">💰 Expenses</div>
  </div>

<dialog id="confirm-dialog">
  <div id="dialog-text" style="font-size:.9rem"></div>
  <div class="dialog-actions">
    <button class="warn" onclick="dialogAction(false)">Cancel</button>
    <button onclick="dialogAction(true)">Confirm</button>
  </div>
</dialog>

<script>
const LS_EXP = "bashantu_expenses";
const LS_PROFILE = "bashantu_profile";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
function ls(k, d) {
  try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
}
function lsSet(k, v) { localStorage.setItem(k, JSON.stringify(v)); }

let lastTripData = null, lastFare = null;
let pendingDialog = null;

function showTab(tab) {
  document.getElementById("view-home").style.display = tab === "home" ? "" : "none";
  document.getElementById("view-expenses").style.display = tab === "expenses" ? "" : "none";
  document.getElementById("tab-home").classList.toggle("active", tab === "home");
  document.getElementById("tab-expenses").classList.toggle("active", tab === "expenses");
  if (tab === "expenses") renderExpenses();
}

function confirmDialog(text, fn) {
  pendingDialog = fn;
  document.getElementById("dialog-text").textContent = text;
  document.getElementById("confirm-dialog").showModal();
}
function dialogAction(ok) {
  const fn = pendingDialog; pendingDialog = null;
  document.getElementById("confirm-dialog").close();
  if (fn) fn(ok);
}

function badge(status) {
  const map = {
    "Detected": ["detected", "Detected"],
    "Delayed": ["delayed", "Delayed"],
    "Not detected": ["notdetected", "Not detected"],
    "Insufficient data": ["insufficient", "Insufficient data"],
  };
  const [cls, label] = map[status] || ["insufficient", status];
  return '<span class="badge ' + cls + '">' + esc(label) + "</span>";
}

function render(d) {
  lastTripData = d;
  const v = document.getElementById("verdict");
  const t = document.getElementById("trips");
  if (d.error) {
    v.style.display = "block"; v.className = "info";
    v.innerHTML = '<div class="v err">' + esc(d.error) + "</div>";
    t.innerHTML = ""; return;
  }
  const isWait = d.verdict === "Wait";
  const isGrab = d.verdict === "Consider Grab";
  v.style.display = "block";
  v.className = isWait ? "wait" : (isGrab ? "grab" : "info");
  v.innerHTML =
    '<div class="v">' + esc(d.verdict) + "</div>" +
    '<div class="r">' + esc(d.reason) + "</div>" +
    '<div class="note">No direct alternative bus on this route. ' +
    "T815 is a one-way loop; estimates are estimates.</div>";
  t.innerHTML = (d.trips || []).map(tr =>
    '<div class="trip">' +
      '<div class="t-top"><span class="t-time">' + esc(tr.eta_arrive_kk10_hm) + "</span>" +
      badge(tr.status) + "</div>" +
      '<div class="t-detail">Bus reaches KK10 ~' + esc(tr.eta_arrive_kk10_hm) +
      " · arrives Phileo ~" + esc(tr.sched_arrive_phileo_hm) +
      (tr.status === "Delayed" ? " (+" + esc(tr.delay_min) + " min est)" : "") + "</div>" +
      (tr.passed_kk10 ? '<div class="t-detail">Bus already passed KK10 on this lap.</div>' : "") +
      (tr.bus_near ? '<div class="t-detail">Last seen near ' + esc(tr.bus_near) +
        (tr.bus_seen_age_sec != null ? ", " + esc(tr.bus_seen_age_sec) + "s ago" : "") + "</div>" : "") +
    "</div>"
  ).join("");
  const st = document.getElementById("status");
  st.textContent = d.data && d.data.recorder_live
    ? "Live data from recorder (updated every minute)."
    : "Live data unavailable — timetable only.";
}

async function load() {
  const dl = document.getElementById("deadline").value;
  document.getElementById("go").disabled = true;
  try {
    const q = dl ? "?deadline=" + encodeURIComponent(dl) : "";
    const r = await fetch("/api/t815" + q);
    render(await r.json());
  } catch (e) {
    render({ error: "Could not reach the API: " + e.message });
  } finally {
    document.getElementById("go").disabled = false;
  }
}

async function loadFare() {
  const p = document.getElementById("profile").value;
  lsSet(LS_PROFILE, p);  // selection kept on this device only
  const box = document.getElementById("farebox");
  const bar = document.getElementById("recordbar");
  try {
    const r = await fetch("/api/fares?profile=" + encodeURIComponent(p));
    const d = await r.json();
    lastFare = d.fare;
    if (!d.fare) {
      box.style.display = "none"; bar.style.display = "none"; return;
    }
    box.style.display = "block";
    document.getElementById("f-price").textContent = "RM " + d.fare.amount.toFixed(2);
    document.getElementById("f-basis").textContent =
      d.fare.profile.label + " · " + d.fare.basis + " · " + d.fare.payment;
    document.getElementById("f-saved").textContent =
      d.fare.saved > 0 ? "Saves RM " + d.fare.saved.toFixed(2) + " vs normal fare" : "";
    document.getElementById("f-src").textContent =
      "Estimate — check Rapid KL for official fares. Last checked " + d.fare.last_checked + ".";
    document.getElementById("record-q").textContent =
      "Your estimated fare is RM " + d.fare.amount.toFixed(2) + ". Record this expense?";
    bar.style.display = "";
  } catch (e) {
    box.style.display = "none";
  }
}

function recordExpense(yes) {
  document.getElementById("recordbar").style.display = "none";
  if (!yes || !lastFare) return;
  const d = new Date();
  const rec = {
    ts: d.getTime(),
    date: d.toISOString().slice(0, 10),
    time: d.toTimeString().slice(0, 5),
    route: lastFare.route_id,
    from: "KK10 (Kolej Kediaman Kesepuluh)",
    to: "MRT Phileo Damansara",
    profile: lastFare.profile.id,
    amount: lastFare.amount,
    normal_fare: lastFare.normal_fare,
    source: "original",
  };
  const list = ls(LS_EXP, []);
  list.push(rec);
  lsSet(LS_EXP, list);
  renderExpenses();
}

function monthKey(iso) { return iso.slice(0, 7); }

function renderExpenses() {
  const list = ls(LS_EXP, []);
  const now = new Date();
  const mk = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  const month = list.filter(r => monthKey(r.date) === mk);
  const total = month.reduce((s, r) => s + r.amount, 0);
  const saved = month.reduce((s, r) => s + (r.normal_fare - r.amount), 0);
  document.getElementById("monthbox").innerHTML =
    '<div class="monthtotal">RM ' + total.toFixed(2) + '</div>' +
    '<div class="sub">This month · ' + month.length + ' journey' + (month.length === 1 ? "" : "s") +
    (saved > 0 ? ' · saved RM ' + saved.toFixed(2) : "") + '</div>';
  const el = document.getElementById("explist");
  if (!list.length) {
    el.innerHTML = '<div class="empty">No records yet. After a trip, tap "Yes, record" on the fare card.</div>';
    return;
  }
  el.innerHTML = list.slice().reverse().map((r, i) =>
    '<div class="exp"><span class="x" onclick="delExp(' + (list.length - 1 - i) + ')">✕</span>' +
    "RM " + r.amount.toFixed(2) + " · " + esc(r.route) + " · " + esc(r.profile) +
    '<div class="d">' + esc(r.date) + " " + esc(r.time) + " · " + esc(r.from) + " → " + esc(r.to) + "</div></div>"
  ).join("");
}

function delExp(i) {
  const list = ls(LS_EXP, []);
  const rec = list[i];
  confirmDialog("Delete this RM " + rec.amount.toFixed(2) + " record?", (ok) => {
    if (!ok) return;
    list.splice(i, 1);
    lsSet(LS_EXP, list);
    renderExpenses();
  });
}

function resetAll() {
  confirmDialog("Delete ALL locally stored expenses and preferences on this device?", (ok) => {
    if (!ok) return;
    localStorage.removeItem(LS_EXP);
    localStorage.removeItem(LS_PROFILE);
    renderExpenses();
  });
}

// restore profile selection
const savedP = ls(LS_PROFILE, "standard");
document.getElementById("profile").value = savedP;
load();
loadFare();
setInterval(load, 60000);
</script>
</body>
</html>`;
