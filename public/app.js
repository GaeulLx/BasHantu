// Bas Hantu — frontend logic. No frameworks, no build step.
// All state (profile, expenses) stays in localStorage on this device.

const LS_EXP = "bashantu_expenses";
const LS_PROFILE = "bashantu_profile";

let lastFare = null;
let pendingDialog = null;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function ls(k, d) {
  try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
}
function lsSet(k, v) { localStorage.setItem(k, JSON.stringify(v)); }

/* ---------- tabs ---------- */
function showTab(tab) {
  for (const v of ["home", "expenses", "settings"]) {
    document.getElementById("view-" + v).classList.toggle("hidden", v !== tab);
    document.querySelector(`.tab[data-tab="${v}"]`).classList.toggle("active", v === tab);
  }
  if (tab === "expenses") renderExpenses();
}

/* ---------- dialog ---------- */
function confirmDialog(text, fn) {
  pendingDialog = fn;
  document.getElementById("dialog-text").textContent = text;
  document.getElementById("confirm-dialog").showModal();
}
function dialogAction(ok) {
  const fn = pendingDialog;
  pendingDialog = null;
  document.getElementById("confirm-dialog").close();
  if (fn) fn(ok);
}

/* ---------- home: verdict + trips ---------- */
function badge(status) {
  const map = {
    "Detected": ["detected", "Detected"],
    "Delayed": ["delayed", "Delayed"],
    "Not detected": ["notdetected", "Not detected"],
    "Insufficient data": ["insufficient", "Insufficient data"],
  };
  const [cls, label] = map[status] || ["insufficient", status];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function render(d) {
  const v = document.getElementById("verdict");
  const t = document.getElementById("trips");
  if (d.error) {
    v.classList.remove("hidden");
    v.className = "verdict info err";
    v.querySelector(".v").textContent = d.error;
    v.querySelector(".r").textContent = "";
    t.innerHTML = "";
    return;
  }
  const isWait = d.verdict === "Wait";
  const isGrab = d.verdict === "Consider Grab";
  v.classList.remove("hidden");
  v.className = "verdict " + (isWait ? "wait" : isGrab ? "grab" : "info");
  v.querySelector(".v").textContent = d.verdict;
  v.querySelector(".r").textContent = d.reason;

  t.innerHTML = (d.trips || []).map(tr => `
    <div class="trip">
      <div class="t-top">
        <div><div class="t-time">${esc(tr.eta_arrive_kk10_hm)}</div>
             <div class="t-eta">bus at KK10 · arr Phileo ${esc(tr.sched_arrive_phileo_hm)}</div></div>
        ${badge(tr.status)}
      </div>
      ${tr.status === "Delayed" ? `<div class="t-detail">Running ~${esc(tr.delay_min)} min late (estimate).</div>` : ""}
      ${tr.passed_kk10 ? `<div class="t-detail">Bus already passed KK10 on this lap.</div>` : ""}
      ${tr.bus_near ? `<div class="t-detail">Last seen near ${esc(tr.bus_near)}${tr.bus_seen_age_sec != null ? ", " + esc(tr.bus_seen_age_sec) + "s ago" : ""}.</div>` : ""}
    </div>`).join("");

  const st = document.getElementById("status");
  if (d.data && d.data.recorder_live) {
    st.textContent = "Live — recorder updated a minute ago";
    st.className = "statusline live";
  } else {
    st.textContent = "Live data unavailable — timetable only";
    st.className = "statusline down";
  }
}

async function load() {
  const dl = document.getElementById("deadline").value;
  const go = document.getElementById("go");
  go.disabled = true;
  try {
    const q = dl ? "?deadline=" + encodeURIComponent(dl) : "";
    const r = await fetch("/api/t815" + q);
    render(await r.json());
  } catch (e) {
    render({ error: "Could not reach the API: " + e.message });
  } finally {
    go.disabled = false;
  }
}

/* ---------- fare ---------- */
async function loadFare() {
  const p = document.getElementById("profile").value;
  lsSet(LS_PROFILE, p); // this device only
  const box = document.getElementById("farebox");
  const bar = document.getElementById("recordbar");
  bar.classList.add("hidden");
  try {
    const r = await fetch("/api/fares?profile=" + encodeURIComponent(p));
    const d = await r.json();
    lastFare = d.fare;
    if (!d.fare) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    document.getElementById("f-price").textContent = "RM " + d.fare.amount.toFixed(2);
    document.getElementById("f-basis").textContent =
      `${d.fare.profile.label} · ${d.fare.basis} · ${d.fare.payment}`;
    document.getElementById("f-saved").textContent =
      d.fare.saved > 0 ? `Saves RM ${d.fare.saved.toFixed(2)} vs normal fare` : "";
    document.getElementById("f-src").textContent =
      `Estimate — check Rapid KL for official fares · checked ${d.fare.last_checked} · mrt.com.my`;
    document.getElementById("record-q").textContent =
      `Your estimated fare is RM ${d.fare.amount.toFixed(2)}. Record this expense?`;
    bar.classList.remove("hidden");
  } catch {
    box.classList.add("hidden");
  }
}

/* ---------- expenses ---------- */
function recordExpense(yes) {
  document.getElementById("recordbar").classList.add("hidden");
  if (!yes || !lastFare) return;
  const d = new Date();
  const rec = {
    ts: d.getTime(),
    date: d.toISOString().slice(0, 10),
    time: d.toTimeString().slice(0, 5),
    route: lastFare.route_id,
    from: "KK10",
    to: "MRT Phileo",
    profile: lastFare.profile.id,
    amount: lastFare.amount,
    normal_fare: lastFare.normal_fare,
  };
  const list = ls(LS_EXP, []);
  list.push(rec);
  lsSet(LS_EXP, list);
}

function monthKey(iso) { return iso.slice(0, 7); }

function renderExpenses() {
  const list = ls(LS_EXP, []);
  const now = new Date();
  const mk = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  const month = list.filter(r => monthKey(r.date) === mk);
  const total = month.reduce((s, r) => s + r.amount, 0);
  const saved = month.reduce((s, r) => s + (r.normal_fare - r.amount), 0);
  document.getElementById("m-total").textContent = "RM " + total.toFixed(2);
  document.getElementById("m-count").textContent = month.length;
  document.getElementById("m-saved").textContent = "RM " + saved.toFixed(2);

  // simple chart: spend per day of month
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const perDay = new Array(days).fill(0);
  for (const r of month) perDay[+r.date.slice(8, 10) - 1] += r.amount;
  const max = Math.max(...perDay, 1);
  document.getElementById("m-chart").innerHTML = perDay.map((v, i) =>
    `<div class="bar" style="height:${Math.max(3, Math.round(60 * v / max))}px" title="day ${i + 1}: RM ${v.toFixed(2)}"></div>`
  ).join("");

  const el = document.getElementById("explist");
  const empty = document.getElementById("exp-empty");
  if (!list.length) {
    el.innerHTML = "";
    empty.style.display = "";
    return;
  }
  empty.style.display = "none";
  el.innerHTML = list.slice().reverse().map((r, i) => {
    const idx = list.length - 1 - i;
    return `<div class="exp">
      <span class="x" onclick="delExp(${idx})">✕</span>
      <span class="amt">RM ${r.amount.toFixed(2)}</span> · ${esc(r.route)} · ${esc(r.profile)}
      <div class="d">${esc(r.date)} ${esc(r.time)} · ${esc(r.from)} → ${esc(r.to)}</div>
    </div>`;
  }).join("");
}

function delExp(i) {
  const list = ls(LS_EXP, []);
  const rec = list[i];
  confirmDialog(`Delete this RM ${rec.amount.toFixed(2)} record?`, ok => {
    if (!ok) return;
    list.splice(i, 1);
    lsSet(LS_EXP, list);
    renderExpenses();
  });
}

function resetAll() {
  confirmDialog("Delete ALL locally stored expenses and preferences on this device?", ok => {
    if (!ok) return;
    localStorage.removeItem(LS_EXP);
    localStorage.removeItem(LS_PROFILE);
    renderExpenses();
  });
}

/* ---------- init ---------- */
document.getElementById("profile").value = ls(LS_PROFILE, "standard");
load();
loadFare();
setInterval(load, 60000);
