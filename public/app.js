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
  for (const v of ["home", "t815", "expenses", "settings"]) {
    document.getElementById("view-" + v).classList.toggle("hidden", v !== tab);
    document.querySelector(`.tab[data-tab="${v}"]`).classList.toggle("active", v === tab);
  }
  if (tab === "expenses") renderExpenses();
  if (tab === "t815") load();
}

/* ---------- journey planner ---------- */
let planFrom = null; // {name, lat, lon} — place, stop, or pin
let planTo = null;
let acTimer = null;
const LS_RECENT = "bashantu_recent_places";

function goPlan(fromId, toId) {
  // quick trip: resolve both stops to coordinates and run the
  // coordinate planner (same path as manual planning)
  planFrom = null;
  planTo = null;
  planJourney();
}

// Resolve a selection or (developer-only) typed lat,lon to a point.
// The visible UI only offers places/stops/pins; the lat,lon parser is
// kept for tests and power users.
function resolvePoint(sel, typedText) {
  if (sel && sel.lat != null && sel.lon != null) {
    return { lat: sel.lat, lon: sel.lon, label: sel.name };
  }
  const m = (typedText || "").match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
  if (m) {
    const lat = +m[1], lon = +m[2];
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { lat, lon, label: `${lat.toFixed(4)}, ${lon.toFixed(4)}` };
    }
  }
  return null;
}

const KIND_LABEL = {
  mall: "Mall", station: "Station", university: "University",
  hospital: "Hospital", attraction: "Attraction", landmark: "Landmark",
};

// Combined autocomplete: Places (from the bundled OSM dataset) first,
// then Bus stops. Never an empty list without explanation.
function attachAutocomplete(inputId, acId, setter) {
  const input = document.getElementById(inputId);
  const ac = document.getElementById(acId);
  input.addEventListener("input", () => {
    setter(null); // selection invalidated by typing
    clearTimeout(acTimer);
    const q = input.value.trim();
    if (q.length < 2) { ac.classList.add("hidden"); return; }
    acTimer = setTimeout(async () => {
      try {
        const [placesR, stopsR] = await Promise.all([
          fetch("/api/places?q=" + encodeURIComponent(q)),
          fetch("/api/stops?q=" + encodeURIComponent(q)),
        ]);
        const places = (await placesR.json()).results || [];
        const stops = (await stopsR.json()).stops || [];
        let html = "";
        if (places.length) {
          html += `<div class="ac-group">Places</div>` + places.map(s =>
            `<div class="ac-item place" data-lat="${esc(s.lat)}" data-lon="${esc(s.lon)}" data-name="${esc(s.name)}">
               <span class="aci-name">${esc(s.name)}</span>
               <span class="aci-kind">${esc(KIND_LABEL[s.kind] ?? "Place")}</span>
             </div>`).join("");
        }
        if (stops.length) {
          html += `<div class="ac-group">Bus stops</div>` + stops.slice(0, 8 - places.length).map(s =>
            `<div class="ac-item" data-lat="${esc(s.lat)}" data-lon="${esc(s.lon)}" data-name="${esc(s.name)}">
               <span class="aci-name">${esc(s.name)}</span>
               <span class="aci-kind">Stop</span>
             </div>`).join("");
        }
        if (!html) {
          html = `<div class="ac-empty">No match. Try a place name (e.g. Pavilion), a stop, or tap the map.</div>`;
        }
        ac.innerHTML = html;
        ac.classList.remove("hidden");
        for (const el of ac.querySelectorAll(".ac-item")) {
          el.onclick = () => {
            const sel = {
              name: el.dataset.name,
              lat: +el.dataset.lat, lon: +el.dataset.lon,
            };
            setter(sel);
            input.value = el.dataset.name;
            ac.classList.add("hidden");
            rememberRecent(sel);
          };
        }
      } catch {
        ac.innerHTML = `<div class="ac-empty">Search unavailable. Try again, or tap the map.</div>`;
        ac.classList.remove("hidden");
      }
    }, 250);
  });
  input.addEventListener("blur", () => setTimeout(() => ac.classList.add("hidden"), 200));
  input.addEventListener("focus", () => {
    if (ac.childElementCount && input.value.trim().length >= 2) ac.classList.remove("hidden");
  });
}

attachAutocomplete("from-input", "from-ac", (v) => { planFrom = v; });
attachAutocomplete("to-input", "to-ac", (v) => { planTo = v; });

/* ---------- recent places (localStorage only) ---------- */
function recentPlaces() { return ls(LS_RECENT, []); }
function rememberRecent(sel) {
  if (!sel || !sel.name) return;
  const list = recentPlaces().filter((r) => r.name !== sel.name);
  list.unshift({ name: sel.name, lat: sel.lat, lon: sel.lon });
  lsSet(LS_RECENT, list.slice(0, 6));
  renderChips();
}
function clearRecentPlaces() {
  localStorage.removeItem(LS_RECENT);
  renderChips();
}

// common-place chips: recents first, then a couple of defaults
function renderChips() {
  const el = document.getElementById("chips");
  if (!el) return;
  const recents = recentPlaces();
  const defaults = [
    { name: "KK10", lat: 3.129867, lon: 101.650516 },
    { name: "MRT Phileo Damansara", lat: 3.128419, lon: 101.642747 },
    { name: "KL Sentral", lat: 3.134111, lon: 101.686515 },
  ].filter((d) => !recents.some((r) => r.name === d.name));
  const chips = [...recents.slice(0, 3), ...defaults].slice(0, 5);
  el.innerHTML = chips.map((c, i) =>
    `<button class="chip${i < recents.slice(0, 3).length ? " recent" : ""}"
      onclick="useChip('${esc(c.name).replace(/'/g, "\\'")}', ${c.lat}, ${c.lon})">${esc(c.name)}</button>`
  ).join("");
}
function useChip(name, lat, lon) {
  // chips fill the EMPTY field (TO first if both empty, else FROM)
  const toEl = document.getElementById("to-input");
  const fromEl = document.getElementById("from-input");
  if (!toEl.value) {
    planTo = { name, lat, lon };
    toEl.value = name;
  } else if (!fromEl.value) {
    planFrom = { name, lat, lon };
    fromEl.value = name;
  } else {
    planTo = { name, lat, lon };
    toEl.value = name;
  }
}
renderChips();

/* ---------- swap endpoints ---------- */
function swapEndpoints() {
  const fromEl = document.getElementById("from-input");
  const toEl = document.getElementById("to-input");
  const tmpVal = fromEl.value; fromEl.value = toEl.value; toEl.value = tmpVal;
  const tmp = planFrom; planFrom = planTo; planTo = tmp;
}

/* ---------- map pin (Leaflet, bundled; tiles optional) ---------- */
let map = null;
let pinMode = null;           // 'pickup' | 'destination' | null
let pickupMarker = null;
let destMarker = null;

function setPinMode(mode) {
  pinMode = pinMode === mode ? null : mode;
  for (const [m, id] of [["pickup", "pin-pickup-btn"], ["destination", "pin-dest-btn"]]) {
    document.getElementById(id).classList.toggle("active", pinMode === m);
  }
  if (pinMode) {
    document.querySelector(".mapnote").textContent =
      pinMode === "pickup" ? "Tap the map to set your PICKUP point." : "Tap the map to set your DESTINATION.";
  } else {
    document.querySelector(".mapnote").textContent = "Select a pin button first, then tap the map. Coordinates stay in your browser.";
  }
}

function setPointFromMap(lat, lon, which) {
  const label = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  if (which === "pickup") {
    planFrom = { lat, lon, name: label };
    document.getElementById("from-input").value = label;
    if (pickupMarker) map.removeLayer(pickupMarker);
    pickupMarker = L.marker([lat, lon], { title: "Pickup" }).addTo(map);
  } else {
    planTo = { lat, lon, name: label };
    document.getElementById("to-input").value = label;
    if (destMarker) map.removeLayer(destMarker);
    destMarker = L.marker([lat, lon], { title: "Destination" }).addTo(map);
  }
  // reverse label: "Near <nearest stop name>, X m from the nearest stop"
  fetch(`/api/nearby-stops?lat=${lat}&lon=${lon}`)
    .then((r) => r.json())
    .then((d) => {
      const near = d.stops && d.stops[0];
      if (near) {
        const friendly = `Near ${near.name} (${near.dist_m} m)`;
        if (which === "pickup") {
          planFrom = { lat, lon, name: friendly };
          document.getElementById("from-input").value = friendly;
        } else {
          planTo = { lat, lon, name: friendly };
          document.getElementById("to-input").value = friendly;
        }
      }
    })
    .catch(() => {});
}

function useMyLocation() {
  // on tap only; coordinates never leave the browser
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setPointFromMap(pos.coords.latitude, pos.coords.longitude, "pickup");
      map.setView([pos.coords.latitude, pos.coords.longitude], 15);
    },
    () => {},
    { enableHighAccuracy: true, timeout: 8000 }
  );
}

function initMap() {
  const mapEl = document.getElementById("map");
  if (!mapEl || typeof L === "undefined") return; // Leaflet failed to load: planner still works via search/coords
  try {
    map = L.map(mapEl, { attributionControl: true }).setView([3.1299, 101.6505], 14);
    // OSM tiles; if tiles fail, the map pane stays blank but the app keeps working
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    map.on("click", (e) => {
      if (!pinMode) return;
      setPointFromMap(e.latlng.lat, e.latlng.lng, pinMode);
    });
  } catch { map = null; }
}
initMap();

async function planJourney() {
  const from = resolvePoint(planFrom, document.getElementById("from-input").value);
  const to = resolvePoint(planTo, document.getElementById("to-input").value);
  const dl = document.getElementById("plan-deadline").value;
  const go = document.getElementById("plan-go");
  const vEl = document.getElementById("plan-verdict");
  const rEl = document.getElementById("plan-results");
  const sEl = document.getElementById("plan-status");

  if (!from || !to) {
    vEl.classList.remove("hidden");
    vEl.className = "verdict info";
    vEl.querySelector(".v").textContent = "Pick where you're going";
    vEl.querySelector(".r").textContent =
      "Search a place or stop, tap a chip, or tap the map to pin it.";
    rEl.innerHTML = "";
    sEl.classList.add("hidden");
    return;
  }
  go.disabled = true;
  go.textContent = "…";
  vEl.classList.remove("hidden");
  vEl.className = "verdict info";
  vEl.querySelector(".v").textContent = "Planning…";
  vEl.querySelector(".r").textContent = "Checking timetables and live buses.";
  rEl.innerHTML = "";
  sEl.classList.remove("hidden");
  sEl.textContent = "Planning…";
  try {
    // ALWAYS the coordinate path: works for stops and non-stop points
    const q = new URLSearchParams({
      flat: from.lat, flon: from.lon, tlat: to.lat, tlon: to.lon,
    });
    if (dl) q.set("deadline", dl);
    const r = await fetch("/api/plan-coords?" + q);
    if (!r.ok) {
      let msg = `API error (${r.status})`;
      try { const j = await r.json(); if (j.error) msg = j.error; } catch {}
      renderPlan({ error: msg }, vEl, rEl, sEl);
    } else {
      renderPlan(await r.json(), vEl, rEl, sEl);
    }
  } catch (e) {
    renderPlan({ error: "Could not reach the API: " + e.message }, vEl, rEl, sEl);
  } finally {
    go.disabled = false;
    go.textContent = "Plan";
  }
}

function renderPlan(d, vEl, rEl, sEl) {
  if (d.error) {
    vEl.classList.remove("hidden");
    vEl.className = "verdict info";
    vEl.querySelector(".v").textContent = d.error;
    vEl.querySelector(".r").textContent = "";
    rEl.innerHTML = "";
    sEl.classList.add("hidden");
    return;
  }
  const isWait = d.verdict === "Wait";
  const isGrab = d.verdict === "Consider Grab";
  const isWalk = d.verdict === "Consider walking";
  vEl.classList.remove("hidden");
  vEl.className = "verdict " + (isWait ? "wait" : (isGrab || isWalk) ? "grab" : "info");
  vEl.querySelector(".v").textContent = d.verdict;
  vEl.querySelector(".r").textContent = d.reason ?? "";

  rEl.innerHTML = (d.routes || []).map(c => `
    <div class="trip planroute">
      <div class="t-top">
        <div><span class="route-chip sm">${esc(c.route_id)}</span>
             <span class="rname">${esc(c.board_stop?.name ?? "")}</span></div>
        ${c.departures[0] ? `<div class="t-time">${esc(c.departures[0].board_at_hm)}</div>` : ""}
      </div>
      <div class="t-detail">
        ${c.walk_to_min ? `Walk ${esc(c.walk_to_min)} min to board · ` : ""}door-to-door ~${esc(c.total_min)} min
        ${c.walk_from_min ? ` · plus ${esc(c.walk_from_min)} min walk at the end` : ""}
      </div>
      <div class="deps">${c.departures.map(dep => `
        <div class="dep">
          <span class="dep-t">${esc(dep.board_at_hm)}</span>
          ${badge(dep.status)}
          <span class="dep-arr">arr ${esc(dep.alight_at_hm)}</span>
          ${dep.seen_age_sec != null ? `<span class="dep-seen">seen ${esc(dep.seen_age_sec)}s ago</span>` : ""}
        </div>`).join("")}
      </div>
    </div>`).join("");

  // nearest stops around each endpoint (coordinate mode)
  const near = [];
  if (d.pickup?.stops?.length) {
    near.push(`<div class="nearest"><span class="nk">Near pickup</span> ` +
      d.pickup.stops.slice(0, 3).map(s =>
        `${esc(s.name)} (${esc(s.dist_m)} m, ${esc(s.walk_min)} min walk)`).join(" · ") + "</div>");
  }
  if (d.destination?.stops?.length) {
    near.push(`<div class="nearest"><span class="nk">Near destination</span> ` +
      d.destination.stops.slice(0, 3).map(s =>
        `${esc(s.name)} (${esc(s.dist_m)} m, ${esc(s.walk_min)} min walk)`).join(" · ") + "</div>");
  }
  if (near.length) {
    rEl.innerHTML = near.join("") + rEl.innerHTML;
  }

  // walk comparison strip (coordinate mode): always visible when present
  if (d.walk && !d.error) {
    const w = d.walk;
    const strip = `<div class="walkstrip">
      <span class="ws-label">🚶 Walking</span>
      <span class="ws-time">${esc(w.walk_min)} min</span>
      <span class="ws-dist">${esc(w.walk_dist_m)} m straight-line · approximate</span>
      ${w.bus_min != null ? `<span class="ws-vs">vs bus ${esc(w.bus_min)} min door-to-door</span>` : ""}
    </div>`;
    rEl.innerHTML = strip + rEl.innerHTML;
  }

  sEl.textContent = d.total_candidates > (d.routes?.length ?? 0)
    ? `${d.total_candidates} direct routes found — showing the next ${d.routes.length}.`
    : "";
  sEl.classList.toggle("hidden", !sEl.textContent);
  // no candidates: never an empty result — show the reason and, when
  // the API provides them, the nearest pickup stops as the partial option
  if (!d.routes?.length && !d.error) {
    rEl.innerHTML =
      (near.length ? near.join("") : "") +
      `<div class="empty">${esc(d.reason || "No direct route found — see the nearest stops above, or consider Grab.")}</div>`;
  }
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
    v.className = "verdict info";
    v.querySelector(".v").classList.remove("err");
    v.querySelector(".v").textContent = d.error;
    v.querySelector(".r").textContent = "Tap Check to retry.";
    t.innerHTML = "";
    document.getElementById("status").textContent = "";
    return;
  }
  const isWait = d.verdict === "Wait";
  const isGrab = d.verdict === "Consider Grab";
  const isStale = d.verdict && d.verdict.startsWith("Live data unavailable");
  v.classList.remove("hidden");
  v.className = "verdict " + (isWait ? "wait" : isGrab ? "grab" : "info");
  v.querySelector(".v").textContent = d.verdict;
  v.querySelector(".r").textContent = d.reason;

  // timetable validity notice
  const note = v.querySelector(".note");
  const validTo = d.timetable_valid_to
    ? ` Timetable data valid to ${d.timetable_valid_to}.`
    : "";
  note.textContent =
    "No direct alternative bus on this route. T815 is a one-way loop; all times are estimates." +
    validTo;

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
    </div>`).join("") ||
    `<div class="empty">${esc(d.reason || "No upcoming trips.")}</div>`;

  const st = document.getElementById("status");
  if (d.data && d.data.recorder_live) {
    st.textContent = "Live — recorder updated a minute ago";
    st.className = "statusline live";
  } else {
    st.textContent = "Live data unavailable — timetable only";
    st.className = "statusline down";
  }
  if (isStale) v.classList.add("stale");
}

/* ---------- My Bus: featured-route switcher ---------- */
const MYBUS_ROUTES = {
  t815: { chips: [
    { label: "KK10 → Phileo", from: "KOLEJ KEDIAMAN KESEPULUH", to: "MRT PHILEO DAMANSARA PINTU A" },
    { label: "Phileo → KK10", from: "MRT PHILEO DAMANSARA PINTU A", to: "KOLEJ KEDIAMAN KESEPULUH" },
  ], defaultFrom: "KOLEJ KEDIAMAN KESEPULUH", defaultTo: "MRT PHILEO DAMANSARA PINTU A",
     hasFare: true },
  t789: { chips: [
    { label: "LRT Univ → Perpustakaan UM", from: "KL1440 LRT UNIVERSITI (TIMUR)", to: "KL1109 PERPUSTAKAAN UM" },
    { label: "LRT Univ → KD Pertama", from: "KL1440 LRT UNIVERSITI (TIMUR)", to: "KL1103 KOLEJ KEDIAMAN PERTAMA UM" },
    { label: "Perpustakaan UM → LRT Univ", from: "KL1109 PERPUSTAKAAN UM", to: "KL1440 LRT UNIVERSITI (TIMUR)" },
  ], defaultFrom: "KL1440 LRT UNIVERSITI (TIMUR)", defaultTo: "KL1109 PERPUSTAKAAN UM",
     hasFare: false },
};
let myBusRoute = "t815";

function setMyBusRoute(key) {
  myBusRoute = key;
  for (const k of ["t815", "t789"]) {
    document.getElementById("rs-" + k).classList.toggle("active", k === key);
  }
  document.getElementById("mb-route-chip").textContent = key === "t815" ? "T815" : "T789";
  document.getElementById("mb-note").textContent = key === "t815"
    ? "No direct alternative bus on this route. T815 is a one-way loop; all times are estimates."
    : "T789 is a one-way loop (LRT Universiti – UM – Pantai Hillpark); all times are estimates.";
  // reset selects (options load with the first API response)
  const fromSel = document.getElementById("mb-from");
  const toSel = document.getElementById("mb-to");
  fromSel.innerHTML = ""; toSel.innerHTML = "";
  renderMyBusChips();
  load();
  // fare: T815 keeps its fare card; T789 has no verified source yet
  document.getElementById("farebox").classList.toggle("hidden", !MYBUS_ROUTES[key].hasFare);
}

// when the route API returns its stop list, populate the From/To selects
function fillRouteSelects(stopNames, fromName, toName) {
  const fromSel = document.getElementById("mb-from");
  const toSel = document.getElementById("mb-to");
  const opts = stopNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
  fromSel.innerHTML = opts;
  toSel.innerHTML = opts;
  fromSel.value = fromName;
  toSel.value = toName;
}

function renderMyBusChips() {
  const cfg = MYBUS_ROUTES[myBusRoute];
  const el = document.getElementById("mb-chips");
  el.innerHTML = cfg.chips.map((c) =>
    `<button class="chip" onclick="useMyBusChip('${esc(c.from).replace(/'/g, "\\'")}', '${esc(c.to).replace(/'/g, "\\'")}')">${esc(c.label)}</button>`
  ).join("");
}
function useMyBusChip(from, to) {
  document.getElementById("mb-from").value = from;
  document.getElementById("mb-to").value = to;
  load();
}
renderMyBusChips();


/* render the generalised /api/route response into the My Bus view */
function renderRoute(d) {
  const v = document.getElementById("verdict");
  const t = document.getElementById("trips");
  const stat = document.getElementById("route-stat");
  if (d.error) {
    v.classList.remove("hidden");
    v.className = "verdict info";
    v.querySelector(".v").textContent = d.error;
    v.querySelector(".r").textContent = "";
    t.innerHTML = "";
    stat.classList.add("hidden");
    return;
  }
  const isWait = d.verdict === "Wait";
  v.classList.remove("hidden");
  v.className = "verdict " + (isWait ? "wait" : d.verdict === "Consider Grab" ? "grab" : "info");
  v.querySelector(".v").textContent = d.verdict;
  v.querySelector(".r").textContent = d.reason;

  // route-level stat line (headway rule detail for T789)
  if (d.route_detail && d.route_detail.rule === "headway") {
    const rd = d.route_detail;
    stat.classList.remove("hidden");
    stat.innerHTML = `Route status: ${badge(d.route_status)} · ` +
      `${rd.observed_vehicles} live bus${rd.observed_vehicles === 1 ? "" : "es"} seen ` +
      `(expected ~${rd.expected_in_service ?? "?"} in service — ${rd.loop_min}-min loop / ${rd.headway_min}-min headway)` +
      (rd.minutes_since_bus_near_from != null
        ? ` · last bus near ${esc(d.from.name)} ${rd.minutes_since_bus_near_from} min ago` : "") +
      (rd.service_note ? ` · ${esc(rd.service_note)}` : "");
  } else {
    stat.classList.add("hidden");
  }

  t.innerHTML = (d.trips || []).map(tr => `
    <div class="trip">
      <div class="t-top">
        <div><div class="t-time">${esc(tr.board_at_hm)}</div>
             <div class="t-eta">at ${esc(d.from.name)} · arr ${esc(d.to.name)} ${esc(tr.arrive_to_hm)}</div></div>
        ${badge(tr.status)}
      </div>
      ${tr.status === "Delayed" ? `<div class="t-detail">Running ~${esc(tr.delay_min)} min late (estimate).</div>` : ""}
      ${tr.bus_near ? `<div class="t-detail">Last seen near ${esc(tr.bus_near)}${tr.bus_seen_age_sec != null ? ", " + esc(tr.bus_seen_age_sec) + "s ago" : ""}.</div>` : ""}
    </div>`).join("") ||
    `<div class="empty">${esc(d.reason || "No upcoming trips.")}</div>`;

  // walk comparison + long-way-round note
  if (d.long_way_round) {
    v.className = "verdict grab";
  }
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
  const st = document.getElementById("status");
  const cfg = MYBUS_ROUTES[myBusRoute];
  const fromName = document.getElementById("mb-from").value || cfg.defaultFrom;
  const toName = document.getElementById("mb-to").value || cfg.defaultTo;

  go.disabled = true;
  go.textContent = "…";
  st.textContent = "Loading live data…";
  st.className = "statusline";
  try {
    const isLegacyT815 = myBusRoute === "t815" &&
      fromName === cfg.defaultFrom && toName === cfg.defaultTo;
    let r;
    if (isLegacyT815) {
      const q = dl ? "?deadline=" + encodeURIComponent(dl) : "";
      r = await fetch("/api/t815" + q);
    } else {
      const q = new URLSearchParams({ from: fromName, to: toName });
      if (dl) q.set("deadline", dl);
      r = await fetch("/api/route/" + myBusRoute + "?" + q);
    }
    if (!r.ok) {
      let msg = `API error (${r.status})`;
      try { const j = await r.json(); if (j.error) msg = j.error; } catch {}
      render({ error: msg });
    } else {
      const d = await r.json();
      if (!isLegacyT815 && d.stops) {
        fillRouteSelects(d.stops, fromName, toName);
        renderRoute(d);
      } else {
        render(d);
      }
    }
  } catch (e) {
    render({ error: "Could not reach the API: " + e.message });
  } finally {
    go.disabled = false;
    go.textContent = "Check";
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
    if (!r.ok) { box.classList.add("hidden"); return; }
    const d = await r.json();
    lastFare = d.fare;
    if (!d.fare) {
      box.classList.remove("hidden");
      box.classList.add("nofare");
      document.getElementById("f-price").textContent = "—";
      document.getElementById("f-basis").textContent = "No fare data for this journey yet.";
      document.getElementById("f-saved").textContent = "";
      document.getElementById("f-src").textContent = "";
      return;
    }
    box.classList.remove("hidden", "nofare");
    document.getElementById("f-price").textContent = "RM " + d.fare.amount.toFixed(2);
    document.getElementById("f-basis").textContent =
      `${d.fare.profile.label} · ${d.fare.basis} · ${d.fare.payment}`;
    document.getElementById("f-saved").textContent =
      d.fare.saved > 0 ? `Saves RM ${d.fare.saved.toFixed(2)} vs normal fare` : "";
    const isOfficial = d.fare.verification === "official";
    document.getElementById("f-src").innerHTML =
      (isOfficial
        ? '<span class="vbadge v-official">✓ Official</span>'
        : '<span class="vbadge v-unverified">Unverified</span>') +
      (d.fare.normal_fare_note ? " " + esc(d.fare.normal_fare_note) : "") +
      ` Last checked ${esc(d.fare.last_checked)} · mrt.com/myrapid` +
      (isOfficial ? "" : " — figure from a 2 Dec check; source page unreachable today.");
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
