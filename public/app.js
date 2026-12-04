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
const LS_FAV_START = "bashantu_favorite_start";

// ---- favorite start (browser-local; replaces the old hardcoded T815
// quicktrip card, which planned a fixed journey regardless of intent) ----
function favoriteStart() { return ls(LS_FAV_START, null); }

function renderFavoriteStart() {
  const fav = favoriteStart();
  const card = document.getElementById("favcard");
  const name = document.getElementById("fav-name");
  const sub = document.getElementById("fav-sub");
  if (fav && fav.name) {
    card.classList.remove("fav-notset");
    name.textContent = fav.name;
    sub.textContent = "Tap to fill From — To is kept";
  } else {
    card.classList.add("fav-notset");
    name.textContent = "Not set";
    sub.textContent = "Tap Save start after picking a From below";
  }
}

// clicking the card's main action: fill From from the favorite (To is
// kept, including a typed valid coordinate); focus rules — nothing
// saved: open the editor; From set and To empty: focus To; both valid:
// plan
function useFavoriteStart() {
  const fav = favoriteStart();
  if (!fav || !fav.name) {
    editFavoriteStart();
    return;
  }
  planFrom = { name: fav.name, lat: fav.lat, lon: fav.lon };
  document.getElementById("from-input").value = fav.name;
  const toInput = document.getElementById("to-input");
  const to = planTo ?? resolvePoint(null, toInput.value);
  if (!to || to.lat == null) {
    toInput.focus(); // From set, To missing: guide the rider to pick a To
    return;
  }
  planTo = { name: to.label ?? to.name, lat: to.lat, lon: to.lon };
  planJourney();
}

function editFavoriteStart() {
  document.getElementById("fav-editor").classList.remove("hidden");
  const fav = favoriteStart();
  if (fav && fav.name) document.getElementById("fav-input").value = fav.name;
  document.getElementById("fav-input").focus();
}

// selection made inside the favorite editor's autocomplete
let favTypedSelection = null;

function saveFavoriteStart() {
  const text = document.getElementById("fav-input").value.trim();
  // a selection from autocomplete carries coordinates; typed-only
  // text without coordinates is not a saveable start
  const sel = favTypedSelection ?? resolvePoint(null, text);
  if (!sel || !sel.name && !sel.label) return;
  const name = sel.name ?? sel.label;
  lsSet(LS_FAV_START, { name, lat: sel.lat, lon: sel.lon });
  favTypedSelection = null;
  document.getElementById("fav-editor").classList.add("hidden");
  renderFavoriteStart();
}

function clearFavoriteStart() {
  localStorage.removeItem(LS_FAV_START);
  favTypedSelection = null;
  document.getElementById("fav-input").value = "";
  document.getElementById("fav-editor").classList.add("hidden");
  renderFavoriteStart();
}

// Save the currently selected/typed From as the favorite start
function saveStartFromSelection() {
  const sel = planFrom ?? resolvePoint(null, document.getElementById("from-input").value);
  if (!sel) return;
  const name = sel.name ?? sel.label;
  if (!name) return;
  lsSet(LS_FAV_START, { name, lat: sel.lat, lon: sel.lon });
  renderFavoriteStart();
}

// favorite editor gets the same combined autocomplete as From/To
attachAutocomplete("fav-input", "fav-ac", (sel) => {
  // typing invalidates the previous selection; only a picked item is
  // kept as a saveable candidate
  favTypedSelection = sel ? { name: sel.name, lat: sel.lat, lon: sel.lon } : null;
});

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

// Local matching suggestions for nicknames the remote stop search
// misses (exact substring only). Coordinates verified: KK5 is the GTFS
// stop 12000799 (rapid-bus-mrtfeeder/stops.txt); KK8 is a campus
// landmark (Kinabalu Residential College, no GTFS stop — no fictitious
// stop id); Mid Valley mall point is the OSM mall centroid.
const LOCAL_SUGGESTIONS = [
  {
    name: "KK5 — Kolej Kediaman Kelima",
    kind: "Stop",
    lat: 3.1267, lon: 101.659745,
    aliases: ["kk5", "kediaman kelima", "kk kelima", "kelima", "kolej kediaman kelima"],
  },
  {
    name: "KK10 — Kolej Kediaman Kesepuluh",
    kind: "Stop",
    lat: 3.129867, lon: 101.650516,
    aliases: ["kk10", "kk sepuluh", "kesepuluh", "kolej kediaman kesepuluh"],
  },
  {
    name: "KK8 — Kinabalu Residential College (landmark)",
    kind: "Landmark",
    lat: 3.12999, lon: 101.64944,
    aliases: ["kk8", "kinabalu", "kinabalu residential college", "kediaman kelapan", "kedelapan"],
  },
  {
    name: "Mid Valley Megamall",
    kind: "Mall",
    lat: 3.11825, lon: 101.677067,
    aliases: ["mid valley", "midvalley", "megamall", "mv", "the gardens"],
  },
  // rail stations (official Prasarana Rapid Rail feed, src/rail-data.json):
  // coordinates are the GTFS stop coords, kind "Rail", selectable like
  // any stop so Plan can offer the verified rail fallback
  {
    name: "MRT Tun Razak Exchange (TRX)",
    kind: "Rail",
    lat: 3.142403, lon: 101.720156,
    aliases: ["trx", "tun razak exchange", "tun razak", "mrt trx", "kg20"],
  },
  {
    name: "MRT Phileo Damansara",
    kind: "Rail",
    lat: 3.129864, lon: 101.642471,
    aliases: ["phileo", "phileo damansara", "mrt phileo", "kg12"],
  },
  {
    name: "Pasar Seni (MRT/LRT)",
    kind: "Rail",
    lat: 3.142439, lon: 101.69531,
    aliases: ["pasar seni", "pasar", "kj14", "kg16"],
  },
  {
    name: "KL Sentral (rail)",
    kind: "Rail",
    lat: 3.133649, lon: 101.685557,
    aliases: ["kl sentral", "sentral", "kls", "kj15", "mr1"],
  },
];

// normalized-substring match on name + aliases ("kk kelima" hits the
// KK5 alias; "mid valley meg" hits the mall's name)
function matchLocalSuggestions(q) {
  const nq = q.toLowerCase().replace(/\s+/g, " ").trim();
  if (!nq) return [];
  return LOCAL_SUGGESTIONS.filter((s) =>
    s.name.toLowerCase().includes(nq) ||
    s.aliases.some((a) => nq.includes(a) || a.includes(nq)));
}

function localSuggestionHtml(matches) {
  if (!matches.length) return "";
  return `<div class="ac-group">Suggestions</div>` + matches.map(s =>
    `<div class="ac-item" data-lat="${esc(s.lat)}" data-lon="${esc(s.lon)}" data-name="${esc(s.name)}">
       <span class="aci-name">${esc(s.name)}</span>
       <span class="aci-kind">${esc(s.kind)}</span>
     </div>`).join("");
}

// Client-side stop search over the one-time /api/stops-db fetch:
// a server-side leading-wildcard LIKE is a full table scan per
// keystroke (D1 read budget), so the page pulls the stop index once
// (~6k stops, cacheable) and searches in the browser.
let stopsDbCache = null;
async function getStopsDb() {
  if (stopsDbCache) return stopsDbCache;
  try {
    const r = await fetch("/api/stops-db");
    // rows as [stop_id, name, lat, lon]
    stopsDbCache = await r.json();
  } catch { stopsDbCache = []; }
  return stopsDbCache;
}

function searchStopsLocally(db, q, limit) {
  const ql = q.toLowerCase();
  const hits = [];
  for (const s of db) {
    if (s[1].toLowerCase().includes(ql)) {
      hits.push({ stop_id: s[0], name: s[1], lat: s[2], lon: s[3] });
      if (hits.length >= limit * 3) break;
    }
  }
  // shortest names first (primary stop over variants)
  hits.sort((a, b) => a.name.length - b.name.length);
  return hits.slice(0, limit);
}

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
      // local suggestions first: always available, independent of the
      // remote search (nicknames the exact-substring stop API misses)
      const localHtml = localSuggestionHtml(matchLocalSuggestions(q));
      try {
        const [placesR, stopsDb] = await Promise.all([
          fetch("/api/places?q=" + encodeURIComponent(q)),
          getStopsDb(),
        ]);
        const places = (await placesR.json()).results || [];
        const stops = searchStopsLocally(stopsDb, q, 8);
        let html = localHtml;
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
        // remote search failed: keep the local suggestions (retained
        // remote options are already merged above when the call had
        // succeeded); never drop them because the API errored
        ac.innerHTML = localHtml ||
          `<div class="ac-empty">Search unavailable. Try again, or tap the map.</div>`;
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
    document.querySelector(".mapnote").textContent = "Select a pin button first, then tap the map. Selected points are sent to Bas Hantu to plan a route.";
  }
}

function setPointFromMap(lat, lon, which) {
  if (!map) return; // map collapsed/failed: pin actions are inert by design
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
  // geolocation is used on tap only; the selected point is sent to the
  // plan API when the rider runs a search (see mapnote)
  if (!navigator.geolocation || !map) return;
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
  // map is visible by default (as in baseline): create it at load so
  // Leaflet measures the laid-out container correctly. initMap also
  // re-validates size on every layout change (idle -> results grid).
  const mapEl = document.getElementById("map");
  if (!mapEl || typeof L === "undefined") return; // Leaflet failed to load: planner still works via search/coords
  if (map) { map.invalidateSize(); return; } // already created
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
    map.invalidateSize();
  } catch { map = null; }
}
initMap();

let mapShown = true;
let mapInited = false;

// optional collapse affordance when a collapse control exists; with the
// map visible by default this is inert unless markup provides the button
function toggleMap() {
  const body = document.getElementById("map-body");
  const btn = document.getElementById("map-toggle");
  if (!body || !btn) return;
  mapShown = !mapShown;
  body.classList.toggle("hidden", !mapShown);
  btn.setAttribute("aria-expanded", String(mapShown));
  const label = document.getElementById("map-toggle-label");
  if (label) label.textContent = mapShown ? "Hide map" : "Show map & pin tools";
  if (mapShown && !mapInited) { initMap(); mapInited = true; }
  if (mapShown && map) map.invalidateSize();
}

let planRequest = 0; // stale-search guard: only the latest lands
async function planJourney(preferredRoute) {
  const from = resolvePoint(planFrom, document.getElementById("from-input").value);
  const to = resolvePoint(planTo, document.getElementById("to-input").value);
  const dl = document.getElementById("plan-deadline").value;
  const go = document.getElementById("plan-go");
  const vEl = document.getElementById("plan-verdict");
  const rEl = document.getElementById("plan-results");
  const sEl = document.getElementById("plan-status");

  if (!from || !to) {
    // inline feedback only: the big verdict block stays hidden so the
    // centered idle layout is preserved
    vEl.classList.add("hidden");
    rEl.innerHTML = "";
    sEl.classList.remove("hidden");
    sEl.textContent = from || to
      ? "Pick the other point to search — a place, stop, chip, or map pin."
      : "Pick where you're going: search a place or stop, tap a chip, or tap the map to pin it.";
    updatePlanLayout();
    return;
  }
  const version = ++planRequest;
  go.disabled = true;
  go.textContent = "…";
  // single inline loading message near Find routes; the big verdict
  // and the results panel stay hidden until a real result/error lands.
  // Clearing the results returns repeat searches to the inline-loading
  // idle layout immediately.
  vEl.classList.add("hidden");
  rEl.innerHTML = "";
  sEl.classList.remove("hidden");
  sEl.textContent = "Planning…";
  updatePlanLayout();
  try {
    // ALWAYS the coordinate path: works for stops and non-stop points
    const q = new URLSearchParams({
      flat: from.lat, flon: from.lon, tlat: to.lat, tlon: to.lon,
    });
    if (dl) q.set("deadline", dl);
    if (preferredRoute) q.set("preferred_route", preferredRoute);
    const r = await fetch("/api/plan-coords?" + q);
    const d = await r.json().catch(() => ({}));
    if (version !== planRequest) return; // superseded search: drop it
    if (!r.ok) {
      let msg = `API error (${r.status})`;
      if (d.error) msg = d.error;
      renderPlan({ error: msg }, vEl, rEl, sEl);
    } else {
      renderPlan(d, vEl, rEl, sEl);
    }
  } catch (e) {
    if (version !== planRequest) return; // stale failure: drop it
    renderPlan({ error: "Could not reach the API: " + e.message }, vEl, rEl, sEl);
  } finally {
    if (version === planRequest) {
      go.disabled = false;
      go.textContent = "Find routes";
    }
  }
}

// idle vs results layout: the plan grid centers the form when nothing
// has been searched; a verdict or any result switches to two columns
function updatePlanLayout() {
  const layout = document.querySelector(".plan-layout");
  const verdict = document.getElementById("plan-verdict");
  const results = document.getElementById("plan-results");
  if (!layout || !verdict || !results || !results.children) return;
  const verdictShown = !verdict.classList.contains("hidden");
  const resultsShown = results.children.length > 0;
  layout.classList.toggle("idle", !verdictShown && !resultsShown);
  // idle <-> results changes the map container's width: Leaflet must
  // re-measure or tiles/drag bounds go stale
  if (map) map.invalidateSize();
}

function renderPlan(d, vEl, rEl, sEl) {
  if (d.error) {
    vEl.classList.remove("hidden");
    vEl.className = "verdict info";
    vEl.querySelector(".v").textContent = d.error;
    vEl.querySelector(".r").textContent = "";
    rEl.innerHTML = "";
    sEl.classList.add("hidden");
    updatePlanLayout();
    return;
  }
  // public-transport choices first: Wait/Switch/itinerary guidance is
  // the headline; Grab is a fallback shown after the bus options, and
  // never as the verdict when any timed bus option exists
  const isWait = d.verdict === "Wait";
  const isGrab = d.verdict === "Consider Grab";
  const isWalk = d.verdict === "Consider walking";
  const isSwitch = d.verdict === "Switch";
  const isGuidance = d.verdict === "Guidance";
  const hasTimedOption = (d.routes?.length ?? 0) > 0 || (d.itineraries?.length ?? 0) > 0;
  const cls = isWait ? "wait"
    : isSwitch ? "switch"
    : isGuidance ? "info"
    : (isWalk || (isGrab && !hasTimedOption)) ? "grab"
    : "info";
  vEl.classList.remove("hidden");
  vEl.className = "verdict " + cls;
  vEl.querySelector(".v").textContent = d.verdict;
  vEl.querySelector(".r").textContent = d.reason ?? "";

  // simplified result cards: clear board → alight, next departure,
  // arrival estimate; itineraries (multi-leg) rendered separately
  // shared compact transit sequence: [walk icon + real minutes] →
  // [bus icon + route code] → arrows → subsequent legs. Rendered only
  // from data-backed fields; nothing invented (no fares, no rail).
  // One place serves direct, multi-leg and shuttle summaries.
  const seqArrow = `<svg class="icon seq-arrow" aria-hidden="true"><use href="#i-arrow"/></svg>`;
  const SEQ_ICON = { walk: "#i-walk", bus: "#i-bus", shuttle: "#i-ghost", transfer: "#i-transfer" };
  // parts: consistent {mode, minutes?, code?} shape. minutes/code are
  // rendered only when present — nothing invented. aria-label carries
  // the full mode text ("Walk 5 min" / "Bus T815").
  const seqItem = (p) => {
    const text = p.mode === "bus" && p.code ? `Bus ${p.code}`
      : p.mode === "walk" && p.minutes ? `Walk ${p.minutes} min`
      : p.mode === "walk" ? "Walk"
      : p.mode === "shuttle" ? "UM campus shuttle"
      : p.mode === "transfer" ? "Transfer"
      : p.label ?? p.mode;
    const icon = SEQ_ICON[p.mode] ?? "#i-bus";
    const visible = p.mode === "bus" ? (p.code ?? "Bus")
      : p.mode === "walk" && p.minutes ? `${p.minutes} min`
      : p.mode === "transfer" ? "Transfer" : "";
    return `
    <span class="seq-item" role="listitem" ${p.title ? `title="${esc(p.title)}"` : ""} aria-label="${esc(text)}">
      <svg class="icon" aria-hidden="true"><use href="${icon}"/></svg>
      ${visible ? `<span class="mono">${esc(visible)}</span>` : ""}
    </span>`;
  };
  const sequenceLine = (parts) => {
    const shown = parts.filter(Boolean);
    if (!shown.length) return "";
    return `<div class="seq-line" role="list" aria-label="Journey sequence">
      ${shown.map((p) => seqItem(p)).join(seqArrow)}
    </div>`;
  };

  const routeCard = (c) => {
    const dep = c.departures[0];
    // sequence: access walk (only when the snap provided minutes) → bus
    const seq = sequenceLine([
      c.walk_to_min ? { mode: "walk", minutes: c.walk_to_min, title: `Walk ${c.walk_to_min} min to ${c.board_stop?.name ?? "stop"}` } : null,
      { mode: "bus", code: c.route_id },
    ]);
    return `
    <div class="trip planroute">
      <div class="t-top">
        <div><span class="rname">${esc(c.board_stop?.name ?? "")} → ${esc(c.alight_stop?.name ?? "")}</span></div>
        ${dep ? `<div class="t-time">${esc(dep.board_at_hm)}</div>` : ""}
      </div>
      ${seq}
      <div class="t-detail">
        ${dep ? `arr ~${esc(dep.alight_at_hm)}` : "no departure shown"}
        ${c.total_min != null ? ` · door-to-door ~${esc(c.total_min)} min` : ""}
      </div>
      <div class="deps">${c.departures.map(dep => `
        <div class="dep">
          <span class="dep-t">${esc(dep.board_at_hm)}</span>
          ${badge(dep.status)}
          <span class="dep-arr">arr ${esc(dep.alight_at_hm)}</span>
          ${dep.seen_age_sec != null ? `<span class="dep-seen">seen ${esc(dep.seen_age_sec)}s ago</span>` : ""}
        </div>`).join("")}
      </div>
      <button type="button" class="chip" data-missed-route="${esc(c.route_id)}">Missed this bus</button>
      <button type="button" class="chip"
        data-ax-route="${esc(c.route_id)}"
        data-ax-board="${esc(c.board_stop?.stop_id ?? "")}"
        data-ax-alight="${esc(c.alight_stop?.stop_id ?? "")}"
        data-ax-board-name="${esc(c.board_stop?.name ?? "")}"
        data-ax-alight-name="${esc(c.alight_stop?.name ?? "")}">Add expense</button>
    </div>`;
  };

  // multi-leg itinerary card: legs board→alight with transfer walks;
  // end-to-end estimate only when every leg is timetable-backed
  const itineraryCard = (it) => {
    // sequence: access walk → each bus leg → same-stop transfer between
    // access walk -> leg -> (transfer walk from data) -> leg -> egress
    // walk; built with flatMap so interleave follows the data directly
    const seqParts = [
      it.access_walk_min ? { mode: "walk", minutes: it.access_walk_min, title: `Walk ${it.access_walk_min} min to ${it.legs[0]?.board_stop ?? "stop"}` } : null,
      ...it.legs.flatMap((leg, i) => {
        const out = [{ mode: "bus", code: leg.route_id }];
        const tw = it.legs[i + 1]?.transfer_walk_min;
        if (tw) out.push({ mode: "walk", minutes: tw, title: `Transfer walk ${tw} min` });
        return out;
      }),
      it.egress_walk_min ? { mode: "walk", minutes: it.egress_walk_min, title: "Walk from the last stop" } : null,
    ];
    const legs = it.legs.map((leg, i) => `
      <div class="dep">
        <span class="dep-t">${esc(leg.board_at_hm)}</span>
        <span class="route-chip sm">${esc(leg.route_id)}</span>
        ${leg.status ? badge(leg.status) : `<span class="vbadge v-unverified">Scheduled</span>`}
        <span class="dep-arr">${esc(leg.board_stop)} → ${esc(leg.alight_stop)}, arr ${esc(leg.alight_at_hm)}</span>
      </div>
      ${leg.transfer_walk_min ? `<div class="t-detail">Transfer: ${esc(leg.transfer_walk_min)} min walk</div>` : ""}`).join("");
    const timed = it.fully_timed
      ? ` · end-to-end ~${esc(it.total_min)} min`
      : ` · legs are scheduled times, no end-to-end estimate`;
    return `
      <div class="trip planroute itinerary">
        <div class="t-top">
          <div><span class="route-chip sm">${esc(it.label)}</span>
               <span class="rname">${esc(it.summary)}</span></div>
        </div>
        ${sequenceLine(seqParts)}
        <div class="deps">${legs}</div>
        <div class="t-detail">${timed}${it.note ? ` · ${esc(it.note)}` : ""}</div>
      <div class="leg-expense-row">${it.legs.map((leg, i) => `
        <button type="button" class="chip"
          data-ax-route="${esc(leg.route_id)}"
          data-ax-board="${esc(leg.board_stop_id ?? "")}"
          data-ax-alight="${esc(leg.alight_stop_id ?? "")}"
          data-ax-board-name="${esc(leg.board_stop)}"
          data-ax-alight-name="${esc(leg.alight_stop)}">Add expense — bus ${i + 1} (${esc(leg.route_id)})</button>`).join("")}
      </div>
      </div>`;
  };

  // manual (untimed) alternative journey card: same visual weight as
  // route options, mode icons + labels, ordered steps, official links.
  // No ETA by design — the shuttle leg has no published stop times.
  const MODE_ICON = { walk: "#i-walk", bus: "#i-bus", shuttle: "#i-ghost", transfer: "#i-transfer" };
  const manualCard = (ms) => {
    // compatibility with the currently deployed payload, which has no
    // structured .modes — derive them from the known UM/Mid Valley steps
    let modes = ms.modes;
    if (!modes || !modes.length) {
      const text = (ms.steps || []).join(" ").toLowerCase();
      modes = [];
      if (/shuttle/.test(text)) modes.push({ mode: "shuttle", label: "UM campus shuttle" });
      if (/walk/.test(text)) modes.push({ mode: "walk", label: "Walk" });
      if (/\bt789\b/.test(text)) modes.push({ mode: "bus", label: "Bus T789" });
      if (/change|transfer/.test(text)) modes.push({ mode: "transfer", label: "Transfer" });
      if (/\bt788\b/.test(text)) modes.push({ mode: "bus", label: "Bus T788" });
    }
    modes = modes.map((m) => `
      <span class="mode-chip">
        <svg class="icon" aria-hidden="true"><use href="${MODE_ICON[m.mode] ?? "#i-bus"}"/></svg>
        <span>${esc(m.label)}</span>
      </span>`).join("");
    // semantic ordered list in travel order: stable number column,
    // left-aligned text (the reused .dep row was right-aligning and
    // scrambling on narrow phones)
    const steps = (ms.steps || []).length ? `
      <ol class="manual-steps">
        ${(ms.steps || []).map((st) => `<li>${esc(st)}</li>`).join("")}
      </ol>` : "";
    const links = (ms.links || []).map((l) =>
      `<a class="manual-link" href="${esc(l.url)}" rel="noopener">${esc(l.text)}</a>`).join("");
    const hasDetail = ms.steps?.length > 0 || links.length > 0;
    // compact sequence from the derived modes: shuttle → walk → bus
    // legs (actual route codes only) → transfer; shuttle/walk minutes
    // are NOT invented, so they appear as icons without a number
    const seqParts = (ms.modes || []).map((m) => {
      if (m.mode === "bus") {
        const code = /t\d+/i.test(m.label) ? m.label.replace(/bus\s*/i, "") : "";
        return { mode: "bus", code, title: m.label };
      }
      // untimed walk and shuttle keep their icon + full text label,
      // never a number (no data-backed minutes exist)
      return { mode: m.mode, title: m.label };
    });
    return `
      <div class="trip planroute manual">
        <div class="t-top">
          <div><span class="route-chip sm">${esc(ms.label)}</span>
               <span class="rname">${esc(ms.summary ?? "")}</span></div>
        </div>
        ${seqParts.length ? sequenceLine(seqParts) : ""}
        <div class="mode-row">${modes || ""}</div>
        ${hasDetail ? `
        <details class="disclose">
          <summary>Steps and shuttle info</summary>
          ${steps}
          <div class="t-detail manual-note">
            ${esc(ms.note ?? "")}
            ${links ? `<span class="manual-links">${links}</span>` : ""}
          </div>
          ${ms.shuttle_hint ? `<div class="shuttle-hint">${ms.shuttle_hint}</div>` : ""}
        </details>` : `<div class="t-detail">${esc(ms.note ?? "")}</div>`}
      </div>`;
  };

  // one collapsed native Nearby-stops disclosure covering both ends
  const nearList = (stops) => stops.slice(0, 3).map(s =>
    `<li>${esc(s.name)} — ${esc(s.dist_m)} m, ${esc(s.walk_min)} min walk</li>`).join("");
  const hasNear = !!(d.pickup?.stops?.length || d.destination?.stops?.length);

  // shuttle hint + service caveat + verified central link, grouped in
  // one disclosure (used by both the no-route card and, when a manual
  // alternative exists, its own disclosure — never duplicated per card)
  const hint = (d.shuttle_guidance || []).map((g) => {
    const link = g.central_page
      ? ` <a href="${esc(g.central_page.url)}" rel="noopener">${esc(g.central_page.text)}</a>`
      : "";
    return `<div class="dep"><span class="dep-arr">${esc(g.label)} — ${esc(g.via)}.</span></div>` +
      (g.service_note ? `<div class="t-detail">${esc(g.service_note)}${link}</div>` : "");
  }).join("");

  const noRouteCard = () => {
    // Consider Grab appears ONLY on the explicit fallback verdict —
    // never inferred from other payload shapes
    const grabApplies = d.verdict === "Consider Grab";
    const walk = d.walk?.walking_faster && d.walk.walk_min != null
      ? `Walking is about ${esc(d.walk.walk_min)} min (${esc(d.walk.walk_dist_m)} m straight-line, approximate).`
      : "";
    const nearSections =
      (d.pickup?.stops?.length ? `<div class="nk">Near pickup</div><ul class="near-list">${nearList(d.pickup.stops)}</ul>` : "") +
      (d.destination?.stops?.length ? `<div class="nk">Near destination</div><ul class="near-list">${nearList(d.destination.stops)}</ul>` : "");
    const detail = hint + nearSections;
    return `
      <div class="trip noroute">
        <div class="v">No transit route found</div>
        ${walk ? `<div class="walkline">${walk}</div>` : ""}
        ${grabApplies ? `<div class="grabline">Consider Grab for this journey.</div>` : ""}
        ${detail ? `
        <details class="disclose near-disclose">
          <summary>${hint ? "Shuttle info &amp; nearby stops" : "Nearby stops"}</summary>
          ${detail}
        </details>` : ""}
      </div>`;
  };

  // walk comparison strip (only meaningful alongside real options)
  const walkStrip = (d.walk && !d.error && (d.routes?.length || d.itineraries?.length))
    ? (() => { const w = d.walk; return `<div class="walkstrip">
        <span class="ws-label">Walking</span>
        <span class="ws-time">${esc(w.walk_min)} min</span>
        <span class="ws-dist">${esc(w.walk_dist_m)} m straight-line · approximate</span>
        ${w.bus_min != null ? `<span class="ws-vs">vs bus ${esc(w.bus_min)} min door-to-door</span>` : ""}
        ${w.walk_warning ? `<span class="ws-warn">⚠ ${esc(w.walk_warning)}</span>` : ""}
      </div>`; })()
    : "";

  // manual alternative and a genuinely faster walk are real options too
  const hasManual = Boolean(d.manual_sequence);
  const walkWins = Boolean(d.walk?.walking_faster);
  const hasOptions = (d.routes?.length ?? 0) + (d.itineraries?.length ?? 0) > 0
    || hasManual || walkWins || Boolean(d.rail);
  // the no-route card replaces the verdict block entirely — hide it so
  // the long paragraph from the API doesn't repeat under the card
  // Rail available is a positive transit finding — show the verdict
  // block alongside the rail card
  vEl.classList.toggle("hidden", (!hasOptions && !d.error) || d.verdict === "Rail available");
  if (d.verdict === "Rail available") {
    // the rail card is the verdict carrier: copy verdict text into card
  }
  // verified rail fallback: compact suggestion naming line + stations;
  // informational only — no times, fares, or transfers invented
  const railCard = (rail, verdictText) => `
    <div class="trip planroute rail">
      <div class="t-top">
        <div><span class="route-chip sm">${esc(rail.line.short)}</span>
             <span class="rname">${esc(rail.line.name)}</span></div>
        <div class="v">${esc(verdictText ?? "Rail available")}</div>
      </div>
      <div class="seq-line" role="list" aria-label="Rail journey sequence">
        <span class="seq-item" role="listitem" aria-label="Walk ${rail.boarding.walk_min} min to ${rail.boarding.name}">
          <svg class="icon" aria-hidden="true"><use href="#i-walk"/></svg>
          <span class="mono">${rail.boarding.walk_min} min</span>
        </span>
        <svg class="icon seq-arrow" aria-hidden="true"><use href="#i-arrow"/></svg>
        <span class="seq-item" role="listitem" aria-label="Rail ${rail.line.short} from ${rail.boarding.name}">
          <svg class="icon" aria-hidden="true"><use href="#i-rail"/></svg>
          <span class="mono">${esc(rail.line.short)}</span>
        </span>
        <svg class="icon seq-arrow" aria-hidden="true"><use href="#i-arrow"/></svg>
        <span class="seq-item" role="listitem" aria-label="Alight at ${rail.alight.name}">
          <svg class="icon" aria-hidden="true"><use href="#i-pin"/></svg>
          <span class="mono">${esc(rail.alight.name)}</span>
        </span>
      </div>
      <div class="t-detail">${esc(rail.boarding.name)} → ${esc(rail.alight.name)} on ${esc(rail.line.name)}. ${esc(rail.note)}</div>
    </div>`;

  rEl.innerHTML = hasOptions
    ? walkStrip +
      (walkWins && !(d.routes?.length || d.itineraries?.length)
        ? `<div class="trip noroute walkonly">
             <div class="v">Walking is likely fastest</div>
             <div class="walkline">About ${esc(d.walk.walk_min)} min (${esc(d.walk.walk_dist_m)} m straight-line, approximate).</div>
           </div>`
        : "") +
      (d.routes || []).map(routeCard).join("") +
      (d.itineraries || []).map(itineraryCard).join("") +
      (d.manual_sequence ? manualCard({ ...d.manual_sequence, shuttle_hint: hint }) : "") +
      (d.rail ? railCard(d.rail, d.verdict) : "") +
      (hasNear ? `
      <details class="disclose near-disclose">
        <summary>Nearby stops</summary>
        ${d.pickup?.stops?.length ? `<div class="nk">Near pickup</div><ul class="near-list">${nearList(d.pickup.stops)}</ul>` : ""}
        ${d.destination?.stops?.length ? `<div class="nk">Near destination</div><ul class="near-list">${nearList(d.destination.stops)}</ul>` : ""}
      </details>` : "")
    : noRouteCard();

  rEl.querySelectorAll("[data-missed-route]").forEach((button) => {
    button.addEventListener("click", () => planJourney(button.dataset.missedRoute));
  });
  rEl.querySelectorAll("[data-ax-route]").forEach((button) => {
    button.addEventListener("click", () => addExpenseFromLeg(
      button.dataset.axRoute, button.dataset.axBoard || null, button.dataset.axAlight || null,
      button.dataset.axBoardName, button.dataset.axAlightName));
  });

  const nOptions = (d.routes?.length ?? 0) + (d.itineraries?.length ?? 0);
  sEl.textContent = d.total_candidates > nOptions
    ? `${d.total_candidates} direct routes found — showing the next ${nOptions}.`
    : "";
  sEl.classList.toggle("hidden", !sEl.textContent);

  updatePlanLayout();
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
    "Scheduled (timetable only)": ["insufficient", "Scheduled · timetable only"],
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
  const isPast = d.verdict === "That time has already passed";
  v.classList.remove("hidden");
  v.className = "verdict " + (isWait ? "wait" : isGrab ? "grab" : "info");
  v.querySelector(".v").textContent = d.verdict;
  v.querySelector(".r").textContent = d.reason;
  if (isPast) {
    v.querySelector(".r").textContent =
      "That time has already passed. Did you mean tomorrow? Tap Tomorrow below for the timetable-only plan.";
  } else if (d.day === "tomorrow") {
    v.querySelector(".r").textContent =
      (d.reason || "") + " (Timetable only — no live tracking for tomorrow.)";
  }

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
      ${tr.bus_near ? `<div class="t-detail">Last seen near ${esc(tr.bus_near)}${tr.bus_seen_age_sec != null ? ", " + esc(tr.bus_seen_age_sec) + "s ago" : ""}${tr.bus_next ? `, heading toward ${esc(tr.bus_next)}` : ""}.</div>` : ""}
    </div>`).join("") ||
    `<div class="empty">${esc(d.reason || "No upcoming trips.")}</div>`;

  const st = document.getElementById("status");
  if (d.data && d.data.recorder_live && !d.data.stale_reason) {
    st.textContent = "Live — recorder updated a minute ago";
    st.className = "statusline live";
  } else {
    // D1 error or stale precompute: show the reason the API reported
    // rather than a silent fallthrough
    st.textContent = d.data && d.data.stale_reason
      ? d.data.stale_reason
      : "Live data unavailable — timetable only";
    st.className = "statusline down";
  }
  if (isStale) v.classList.add("stale");
}

/* ---------- My Bus: featured-route switcher ---------- */
// Route config sourced from route data with STABLE stop IDs (no name
// search): chips/selects carry stop_id, display name is the label.
// Legacy T815 default pair still renders its original verdict via
// /api/t815. No fare gating here — any journey without a fare record
// simply shows "no fare data".
const MYBUS_ROUTES = {
  t815: {
    displayId: "T815",
    chips: [
      { label: "KK10 → Phileo", fromId: "12000801", from: "KOLEJ KEDIAMAN KESEPULUH", toId: "12000750", to: "MRT PHILEO DAMANSARA PINTU A" },
      { label: "Phileo → KK10", fromId: "12000750", from: "MRT PHILEO DAMANSARA PINTU A", toId: "12000801", to: "KOLEJ KEDIAMAN KESEPULUH" },
    ],
    defaultFromId: "12000801", defaultFrom: "KOLEJ KEDIAMAN KESEPULUH",
    defaultToId: "12000750", defaultTo: "MRT PHILEO DAMANSARA PINTU A",
    legacyVerdict: true,
  },
  t789: {
    displayId: "T789",
    chips: [
      { label: "LRT Univ → Perpustakaan UM", fromId: "1001833", from: "KL1440 LRT UNIVERSITI (TIMUR)", toId: "1002427", to: "KL1109 PERPUSTAKAAN UM" },
      { label: "LRT Univ → KD Pertama", fromId: "1001833", from: "KL1440 LRT UNIVERSITI (TIMUR)", toId: "1001596", to: "KL1103 KOLEJ KEDIAMAN PERTAMA UM" },
      { label: "Perpustakaan UM → LRT Univ", fromId: "1002427", from: "KL1109 PERPUSTAKAAN UM", toId: "1001833", to: "KL1440 LRT UNIVERSITI (TIMUR)" },
    ],
    defaultFromId: "1001833", defaultFrom: "KL1440 LRT UNIVERSITI (TIMUR)",
    defaultToId: "1002427", defaultTo: "KL1109 PERPUSTAKAAN UM",
    legacyVerdict: false,
  },
};
let myBusRoute = "t815";
let myBusRequest = 0;

// live stop-ID state for the current My Bus selection (from route data)
let mbFromId = MYBUS_ROUTES.t815.defaultFromId;
let mbToId = MYBUS_ROUTES.t815.defaultToId;

function setMyBusRoute(key) {
  myBusRoute = key;
  // selection is changing: drop the current fare immediately so a
  // stale fare can never be recorded against the new route
  clearFareCard();
  const cfg = MYBUS_ROUTES[key];
  mbFromId = cfg.defaultFromId;
  mbToId = cfg.defaultToId;
  for (const k of ["t815", "t789"]) {
    document.getElementById("rs-" + k).classList.toggle("active", k === key);
  }
  document.getElementById("mb-note").textContent = key === "t815"
    ? "No direct alternative bus on this route. T815 is a one-way loop; all times are estimates."
    : "T789 is a one-way loop (LRT Universiti – UM – Pantai Hillpark); all times are estimates.";
  // reset selects (options load with the first API response)
  const fromSel = document.getElementById("mb-from");
  const toSel = document.getElementById("mb-to");
  fromSel.innerHTML = ""; toSel.innerHTML = "";
  delete fromSel.dataset.label;
  delete toSel.dataset.label;
  renderMyBusChips();
  load();
  loadFare();
}

// when the route API returns its stop list, populate the From/To
// selects with STABLE stop IDs as option values (names are labels only)
function fillRouteSelects(stops, fromId, toId) {
  const fromSel = document.getElementById("mb-from");
  const toSel = document.getElementById("mb-to");
  const opts = stops.map((s) =>
    `<option value="${esc(s.stop_id)}">${esc(s.name)}</option>`).join("");
  fromSel.innerHTML = opts;
  toSel.innerHTML = opts;
  fromSel.value = fromId;
  toSel.value = toId;
}

function renderMyBusChips() {
  const cfg = MYBUS_ROUTES[myBusRoute];
  const el = document.getElementById("mb-chips");
  el.innerHTML = cfg.chips.map((c) =>
    `<button class="chip" onclick="useMyBusChip('${esc(c.fromId)}', '${esc(c.toId)}', '${esc(c.from).replace(/'/g, "\\'")}', '${esc(c.to).replace(/'/g, "\\'")}')">${esc(c.label)}</button>`
  ).join("");
}
function useMyBusChip(fromId, toId, fromName, toName) {
  mbFromId = fromId;
  mbToId = toId;
  const fromSel = document.getElementById("mb-from");
  const toSel = document.getElementById("mb-to");
  // if selects are filled, keep them in sync; otherwise the labels are
  // held until the route API populates them
  if (fromSel.options.length) fromSel.value = fromId;
  if (toSel.options.length) toSel.value = toId;
  fromSel.dataset.label = fromName;
  toSel.dataset.label = toName;
  load();
  loadFare();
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
  if (d.verdict === "That time has already passed") {
    v.querySelector(".r").textContent =
      "That time has already passed. Did you mean tomorrow? Tap Tomorrow below for the timetable-only plan.";
  } else if (d.day === "tomorrow") {
    v.querySelector(".r").textContent =
      (d.reason || "") + " (Timetable only — no live tracking for tomorrow.)";
  }

  // route-level stat line (gap rule detail for T789)
  if (d.route_detail && d.route_detail.rule === "gap") {
    const rd = d.route_detail;
    stat.classList.remove("hidden");
    stat.innerHTML = `Route status: ${badge(d.route_status)} · ` +
      (rd.minutes_since_bus_passed_boarding != null
        ? `a bus passed ${esc(d.from.name)} ${rd.minutes_since_bus_passed_boarding} min ago`
        : "no bus seen passing this stop recently") +
      ` (normal ≤ ${rd.thresholds?.normal ?? "?"} min, check ≤ ${rd.thresholds?.check ?? "?"} min)` +
      (rd.observed_vehicles_now != null ? ` · ${rd.observed_vehicles_now} live bus${rd.observed_vehicles_now === 1 ? "" : "es"} on the route now` : "") +
      (rd.note ? ` · ${esc(rd.note)}` : "") +
      (rd.service_note ? ` · ${esc(rd.service_note)}` : "");
  } else if (d.route_detail && d.route_detail.rule === "headway") {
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
      ${tr.bus_near ? `<div class="t-detail">Last seen near ${esc(tr.bus_near)}${tr.bus_seen_age_sec != null ? ", " + esc(tr.bus_seen_age_sec) + "s ago" : ""}${tr.bus_next ? `, heading toward ${esc(tr.bus_next)}` : ""}.</div>` : ""}
    </div>`).join("") ||
    `<div class="empty">${esc(d.reason || "No upcoming trips.")}</div>`;

  // walk comparison + long-way-round note
  if (d.long_way_round) {
    v.className = "verdict grab";
  }
  const st = document.getElementById("status");
  if (d.data && d.data.recorder_live && !d.data.stale_reason) {
    st.textContent = "Live — recorder updated a minute ago";
    st.className = "statusline live";
  } else {
    // D1 error or stale precompute: show the reason the API reported
    st.textContent = d.data && d.data.stale_reason
      ? d.data.stale_reason
      : "Live data unavailable — timetable only";
    st.className = "statusline down";
  }
}

// Deadline day selector: "today" (default) or "tomorrow" (timetable-only).
let mbDay = "today";

function setDay(day) {
  if (mbDay === day) return;
  mbDay = day;
  document.getElementById("mb-day-today").classList.toggle("on", day === "today");
  document.getElementById("mb-day-tomorrow").classList.toggle("on", day === "tomorrow");
  loadMyBus();
}

async function load() {
  const dl = document.getElementById("deadline").value;
  const go = document.getElementById("go");
  const st = document.getElementById("status");
  const cfg = MYBUS_ROUTES[myBusRoute];
  // selects hold stable stop IDs; fall back to route-data defaults
  // while the selects are still empty (legacy empty-select fix)
  const fromSel = document.getElementById("mb-from");
  const toSel = document.getElementById("mb-to");
  const version = ++myBusRequest;
  const fromId = fromSel.value || mbFromId;
  const toId = toSel.value || mbToId;

  go.disabled = true;
  go.textContent = "…";
  st.textContent = "Loading live data…";
  st.className = "statusline";
  try {
    // legacy T815 default pair keeps its original verdict via /api/t815
    const isLegacyT815 = cfg.legacyVerdict &&
      fromId === cfg.defaultFromId && toId === cfg.defaultToId;
    let r;
    if (isLegacyT815) {
      const q = new URLSearchParams();
      if (dl) q.set("deadline", dl);
      if (mbDay === "tomorrow") q.set("day", "tomorrow");
      r = await fetch("/api/t815" + (q.toString() ? "?" + q : ""));
    } else {
      const q = new URLSearchParams({ from_id: fromId, to_id: toId });
      if (dl) q.set("deadline", dl);
      if (mbDay === "tomorrow") q.set("day", "tomorrow");
      r = await fetch("/api/route/" + myBusRoute + "?" + q);
    }
    const data = await r.json();
    if (version !== myBusRequest) return;
    if (data.stop_options) fillRouteSelects(data.stop_options, fromId, toId);
    if (isLegacyT815) render(data);
    else renderRoute(data);
  } catch (error) {
    if (version === myBusRequest) render({ error: "Could not reach the API: " + error.message });
  } finally {
    if (version === myBusRequest) {
      go.disabled = false;
      go.textContent = "Check";
    }
  }
}

function loadMyBus() {
  mbFromId = document.getElementById("mb-from").value || mbFromId;
  mbToId = document.getElementById("mb-to").value || mbToId;
  load();
  loadFare();
}

/* ---------- fare ---------- */
// Selected journey the fare card currently describes. recordExpense
// stamps the record from this object once; every refresh clears it
// first, and stale async continuations are dropped by version.
let fareJourney = null;
let fareReqVersion = 0;

function showNoFare() {
  lastFare = null;
  fareJourney = null;
  const box = document.getElementById("farebox");
  box.classList.remove("hidden");
  box.classList.add("nofare");
  document.getElementById("f-price").textContent = "—";
  document.getElementById("f-basis").textContent = "No fare data for this journey yet.";
  document.getElementById("f-saved").textContent = "";
  document.getElementById("f-src").textContent = "";
}

function clearFareCard() {
  lastFare = null;
  fareJourney = null;
  const box = document.getElementById("farebox");
  box.classList.add("hidden");
  document.getElementById("recordbar").classList.add("hidden");
}

// Fare journey for the current My Bus selection, sourced from route
// data stop IDs — no name search, so no ambiguity. Every journey gets
// a lookup; journeys without a fare record show "no fare data".
// Concurrency: fareReqVersion increments on every refresh; each async
// continuation (success or error) checks it, so only the latest
// request can touch the card. The confirmed fare is consumed exactly
// once by recordExpense.
async function loadFare() {
  const version = ++fareReqVersion;
  const profileId = document.getElementById("profile").value;
  lsSet(LS_PROFILE, profileId); // this device only
  // route and selection captured BEFORE any await
  const route = MYBUS_ROUTES[myBusRoute].displayId;
  const boardingId = mbFromId;
  const alightId = mbToId;
  const fromName = MYBUS_ROUTES[myBusRoute].defaultFrom;
  const toName = MYBUS_ROUTES[myBusRoute].defaultTo;
  const fromSel = document.getElementById("mb-from");
  const toSel = document.getElementById("mb-to");
  const reqFromName = fromSel.selectedOptions[0]?.textContent || fromSel.dataset.label || fromName;
  const reqToName = toSel.selectedOptions[0]?.textContent || toSel.dataset.label || toName;

  // clear the existing fare immediately on every refresh: the card
  // cannot show (or record) a previous journey's fare while loading
  clearFareCard();

  try {
    const q = new URLSearchParams({
      profile: profileId, route, boarding: boardingId, alight: alightId,
    });
    const r = await fetch("/api/fares?" + q);
    const d = await r.json();
    if (version !== fareReqVersion) return; // superseded: never touch the card
    fareJourney = {
      route: d.journey?.route_id ?? route,
      from: reqFromName,
      to: reqToName,
    };
    lastFare = d.fare;
    // My Bus always offers Add expense for a valid current stop pair:
    // known fares pre-fill; unknown pairs open the manual form
    const box2 = document.getElementById("farebox");
    box2.classList.remove("hidden");
    box2.classList.toggle("nofare", !d.fare);
    const addBtn = document.getElementById("fare-add-btn");
    addBtn.classList.toggle("hidden", !fareJourney);
    if (!d.fare) {
      document.getElementById("f-price").textContent = "—";
      document.getElementById("f-basis").textContent = "No verified fare for this journey — you can still add the expense.";
      document.getElementById("f-saved").textContent = "";
      document.getElementById("f-src").textContent = "";
      document.getElementById("recordbar").classList.add("hidden");
      return;
    }
    const box = document.getElementById("farebox");
    box.classList.remove("hidden", "nofare");
    document.getElementById("f-price").textContent = "RM " + d.fare.amount.toFixed(2);
    document.getElementById("f-basis").textContent =
      `${d.fare.profile.label} · ${d.fare.basis} · ${d.fare.payment}`;
    document.getElementById("f-saved").textContent =
      d.fare.saved > 0 ? `Saves RM ${d.fare.saved.toFixed(2)} vs normal fare` : "";
    const isOfficial = d.fare.verification === "official";
    document.getElementById("f-src").innerHTML =
      (isOfficial
        ? '<span class="vbadge v-official">Official</span>'
        : '<span class="vbadge v-unverified">Unverified</span>') +
      (d.fare.normal_fare_note ? " " + esc(d.fare.normal_fare_note) : "") +
      ` Last checked ${esc(d.fare.last_checked)} · mrt.com/myrapid`;
    document.getElementById("record-q").textContent =
      `Your estimated fare is RM ${d.fare.amount.toFixed(2)}. Record this expense?`;
    document.getElementById("recordbar").classList.remove("hidden");
  } catch {
    // errors are version-guarded too: a stale failure cannot clear a
    // newer request's card
    if (version === fareReqVersion) clearFareCard();
  }
}

/* ---------- expenses ---------- */
// ---- hybrid expense recording: ONE write path for every source ----
// commitExpense(snapshot) is the only function that pushes to LS_EXP.
// snapshot: {route, from, to, amount, normal_fare, profile,
//            estimate, baselineKnown}
// - estimate=true when the amount is a starts-from floor or the rider
//   adjusted it; baselineKnown=false => saved is never invented.
function commitExpense(snap) {
  if (!snap || !/^(T\d+|[A-Za-z]\d{0,6})$/.test(String(snap.route ?? ""))) return false;
  const amt = Number(snap.amount);
  if (!Number.isFinite(amt) || amt < 0 || amt > 100) return false; // RM 0 legitimate, >100 implausible
  const d = new Date();
  const rec = {
    ts: d.getTime(),
    date: d.toISOString().slice(0, 10),
    time: d.toTimeString().slice(0, 5),
    route: String(snap.route).toUpperCase(),
    from: String(snap.from ?? "").slice(0, 60),
    to: String(snap.to ?? "").slice(0, 60),
    profile: String(snap.profile ?? "standard"),
    amount: Math.round(amt * 100) / 100,
    normal_fare: snap.baselineKnown && Number.isFinite(Number(snap.normal_fare))
      ? Math.round(Number(snap.normal_fare) * 100) / 100 : null,
    estimate: Boolean(snap.estimate),
  };
  const list = ls(LS_EXP, []);
  list.push(rec);
  lsSet(LS_EXP, list);
  return true;
}

// My Bus fare-card recording (known fare or rider-confirmed estimate)
function recordExpense(yes) {
  document.getElementById("recordbar").classList.add("hidden");
  if (!yes || !lastFare || !fareJourney) return;
  // stable snapshot of the confirmed fare, consumed once
  const snap = {
    route: fareJourney.route,
    from: fareJourney.from,
    to: fareJourney.to,
    amount: lastFare.amount,
    // baseline is authoritative ONLY for exact verified fares; a
    // starts-from floor is an estimate with no baseline
    normal_fare: lastFare.fare_type === "starts_from" ? null : lastFare.normal_fare,
    profile: lastFare.profile?.id ?? "standard",
    estimate: lastFare.fare_type === "starts_from",
    baselineKnown: lastFare.fare_type !== "starts_from",
  };
  if (commitExpense(snap)) { lastFare = null; fareJourney = null; }
}

// ---- generic Add-expense dialog (My Bus unknown pairs, Plan legs,
// Expenses manual entry). One native dialog, one confirm handler. ----
let pendingAdd = null; // {route, from, to, prefilled, estimate, source}

function openAddExpense(opts) {
  const o = opts ?? {};
  pendingAdd = {
    route: o.route ?? "",
    from: o.from ?? "",
    to: o.to ?? "",
    prefilled: o.amount != null && Number.isFinite(Number(o.amount)) ? Number(o.amount) : null,
    estimate: Boolean(o.estimate),
    source: o.source ?? "manual",
  };
  document.getElementById("ax-route").value = pendingAdd.route;
  document.getElementById("ax-from").value = pendingAdd.from;
  document.getElementById("ax-to").value = pendingAdd.to;
  document.getElementById("ax-amount").value =
    pendingAdd.prefilled != null ? pendingAdd.prefilled.toFixed(2) : "";
  document.getElementById("ax-estimate-note").textContent = pendingAdd.prefilled != null
    ? (pendingAdd.estimate
        ? "Fare is a starts-from estimate — edit to your actual RM."
        : "Fare pre-filled from the verified record.")
    : "No verified fare — enter the RM you actually paid.";
  document.getElementById("add-expense-dialog").showModal();
}

function confirmAddExpense() {
  if (!pendingAdd) { document.getElementById("add-expense-dialog").close(); return; }
  const rawAmount = document.getElementById("ax-amount").value.trim();
  // Number("") === 0, so emptiness must be rejected explicitly — an
  // omitted amount is an error, RM 0 itself is legitimate
  const amount = rawAmount === "" ? NaN : Number(rawAmount);
  const btn = document.getElementById("ax-confirm");
  if (!Number.isFinite(amount) || amount < 0 || amount > 100) {
    document.getElementById("ax-error").textContent = "Enter a valid RM amount (0–100).";
    return; // dialog stays open, no double-possible re-entry
  }
  btn.disabled = true; // block duplicate clicks while committing
  const ok = commitExpense({
    route: document.getElementById("ax-route").value.trim(),
    from: document.getElementById("ax-from").value.trim(),
    to: document.getElementById("ax-to").value.trim(),
    amount,
    // authoritative baseline only for exact verified fares; starts-from
    // pre-fills are estimates with no baseline, whatever the rider paid
    normal_fare: pendingAdd.prefilled != null && !pendingAdd.estimate
      ? pendingAdd.prefilled : null,
    profile: ls(LS_PROFILE, "standard"),
    estimate: pendingAdd.prefilled != null
      ? pendingAdd.estimate
      : true, // no verified fare: the rider-entered amount is the actual paid
    baselineKnown: pendingAdd.prefilled != null && !pendingAdd.estimate,
  });
  btn.disabled = false;
  pendingAdd = null;
  document.getElementById("add-expense-dialog").close();
  const err = document.getElementById("ax-error");
  if (!ok) { err.textContent = "Invalid route or amount."; return; }
  err.textContent = "";
  renderExpenses();
}

function cancelAddExpense() {
  pendingAdd = null;
  document.getElementById("ax-error").textContent = "";
  document.getElementById("add-expense-dialog").close();
}

// Plan: Add expense for a direct bus leg — uses the leg's own route +
// stop ids; /api/fares lookup fills the fare when a record exists
// (missing ids never fall back to the legacy default).
// leg fare lookups share the fareReqVersion counter: if the rider taps
// another leg (or My Bus refreshes) before this response lands, the
// stale result is dropped instead of prefilling the wrong dialog
let axLookupVersion = 0;
async function addExpenseFromLeg(routeId, boardId, alightId, boardName, alightName) {
  const version = ++axLookupVersion;
  const fallback = () => openAddExpense({
    route: routeId ?? "", from: boardName ?? "", to: alightName ?? "", source: "plan",
  });
  if (!routeId || !boardId || !alightId || boardId === alightId) {
    fallback();
    return;
  }
  try {
    const q = new URLSearchParams({
      profile: ls(LS_PROFILE, "standard"), route: routeId, boarding: boardId, alight: alightId,
    });
    const r = await fetch("/api/fares?" + q);
    const d = await r.json();
    if (version !== axLookupVersion) return; // superseded: open nothing
    const fare = d.fare;
    openAddExpense({
      route: routeId,
      from: boardName ?? boardId,
      to: alightName ?? alightId,
      amount: fare ? fare.amount : null,
      estimate: fare ? fare.fare_type === "starts_from" : false,
      source: "plan",
    });
  } catch {
    if (version !== axLookupVersion) return; // stale failure: drop it
    fallback();
  }
}

function monthKey(iso) { return iso.slice(0, 7); }

function renderExpenses() {
  const list = ls(LS_EXP, []);
  const now = new Date();
  const mk = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  const month = list.filter(r => monthKey(r.date) === mk);
  const total = month.reduce((s, r) => s + r.amount, 0);
  // savings only with a known baseline; records with normal_fare null
  // (manual/unknown fares) contribute nothing to the saved figure
  const saved = month.reduce((s, r) => {
    if (r.normal_fare == null || !Number.isFinite(Number(r.normal_fare))) return s;
    // never count negative "savings" from an over-paying ride
    return s + Math.max(0, Number(r.normal_fare) - r.amount);
  }, 0);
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
      <button type="button" class="x" onclick="delExp(${idx})" aria-label="Delete this record">
        <svg class="icon" aria-hidden="true"><use href="#i-close"/></svg>
      </button>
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
    localStorage.removeItem(LS_FAV_START);
    favTypedSelection = null;
    renderExpenses();
    renderFavoriteStart();
  });
}

/* ---------- init ---------- */
document.getElementById("profile").value = ls(LS_PROFILE, "standard");
renderFavoriteStart();
updatePlanLayout();
load();
loadFare();
setInterval(load, 60000);
