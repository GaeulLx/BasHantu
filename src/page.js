// Bas Hantu — minimal mobile page. Static HTML string (no build step).
// Input: deadline. Output: verdict card + next T815 trips at KK10.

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
    margin: 0; padding: 16px; max-width: 480px; margin: 0 auto;
    font-family: system-ui, -apple-system, sans-serif;
    background: #0e1116; color: #e8eaed; min-height: 100vh;
  }
  h1 { font-size: 1.15rem; margin: 4px 0 2px; }
  .sub { color: #9aa0a6; font-size: .8rem; margin-bottom: 14px; }
  label { font-size: .8rem; color: #9aa0a6; display: block; margin-bottom: 4px; }
  .row { display: flex; gap: 8px; }
  input[type=time] {
    flex: 1; padding: 12px; font-size: 1.1rem; border-radius: 10px;
    border: 1px solid #2b3138; background: #161a20; color: #e8eaed;
  }
  button {
    padding: 12px 18px; font-size: 1rem; border-radius: 10px; border: none;
    background: #8ab4f8; color: #0e1116; font-weight: 600;
  }
  button:disabled { background: #2b3138; color: #9aa0a6; }
  #verdict {
    margin-top: 14px; padding: 16px; border-radius: 14px; display: none;
  }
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
  #status { margin-top: 16px; font-size: .7rem; color: #6b7280; }
  .err { color: #ee8080; }
</style>
</head>
<body>
  <h1>👻 Bas Hantu</h1>
  <div class="sub">T815 from KK10 (Kolej Kediaman Kesepuluh) to MRT Phileo Damansara</div>

  <label for="deadline">Need to arrive by</label>
  <div class="row">
    <input type="time" id="deadline" autocomplete="off">
    <button id="go" onclick="load()">Check</button>
  </div>

  <div id="verdict"></div>
  <div id="trips"></div>
  <div id="status">Loading live data…</div>

<script>
let lastData = null;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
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
  lastData = d;
  const v = document.getElementById("verdict");
  const t = document.getElementById("trips");
  if (d.error) {
    v.style.display = "block";
    v.className = "info";
    v.innerHTML = '<div class="v err">' + esc(d.error) + "</div>";
    t.innerHTML = "";
    return;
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
      (tr.status === "Delayed" ? " (+" + esc(tr.delay_min) + " min est)" : "") +
      "</div>" +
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
    const d = await r.json();
    render(d);
  } catch (e) {
    render({ error: "Could not reach the API: " + e.message });
  } finally {
    document.getElementById("go").disabled = false;
  }
}

load();
setInterval(load, 60000);
</script>
</body>
</html>`;
