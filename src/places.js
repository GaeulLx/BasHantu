// Bas Hantu — place search over the bundled OSM-derived dataset.
//
// data/places.json was built once, offline (see commit history): OSM
// Overpass for malls/stations/universities/hospitals/attractions in the
// KL/PJ area + GTFS-verified T815 landmarks. No runtime geocoding calls.
// Places are just coordinates — selecting one feeds /api/plan-coords.

import placesData from "../data/places.json" with { type: "json" };

const PLACES = placesData.places ?? [];

/** Rank a place match: exact name > exact alias > prefix > alias prefix > substring. */
function score(place, q) {
  const name = place.name.toLowerCase();
  const aliases = (place.aliases ?? []).map((a) => a.toLowerCase());
  if (name === q) return 100;
  if (aliases.includes(q)) return 90; // commonly called exactly this
  if (name.startsWith(q)) return 80;
  if (aliases.some((a) => a.startsWith(q))) return 65;
  if (name.includes(q)) return 50;
  if (aliases.some((a) => a.includes(q))) return 40;
  // typo tolerance: within edit distance 1 on any word
  return fuzzy(name, aliases, q);
}

function fuzzy(name, aliases, q) {
  const words = [name, ...aliases].flatMap((s) => s.split(/\s+/));
  for (const w of words) {
    if (w.length > 3 && editDistanceWithin1(w, q)) return 30;
  }
  return 0;
}

function editDistanceWithin1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    edits++;
    if (edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  return true;
}

/** Token-level match: substring OR edit-distance-1 fuzzy. */
function tokenMatches(hay, words, t) {
  if (hay.includes(t)) return true;
  for (const w of words) {
    if (w.length > 3 && editDistanceWithin1(w, t)) return true;
  }
  return false;
}

/**
 * Search places by free text. Returns matches sorted by score.
 * Query tokens must all match (AND across name+aliases, with
 * edit-distance-1 typo tolerance per token).
 */
export function searchPlaces(text, limit = 8) {
  const q = (text ?? "").trim().toLowerCase();
  if (q.length < 2) return [];
  const tokens = q.split(/\s+/);
  const scored = [];
  for (const p of PLACES) {
    const name = p.name.toLowerCase();
    const aliases = (p.aliases ?? []).map((a) => a.toLowerCase());
    const hay = [name, ...aliases].join(" ");
    const words = [name, ...aliases].flatMap((s) => s.split(/\s+/));
    if (!tokens.every((t) => tokenMatches(hay, words, t))) continue;
    const s = Math.min(...tokens.map((t) => score(p, t)));
    if (s > 0) scored.push({ place: p, s });
  }
  // rank: score, then shorter name (the primary venue over spin-offs)
  scored.sort((a, b) =>
    b.s - a.s || a.place.name.length - b.place.name.length ||
    a.place.name.localeCompare(b.place.name)
  );
  return scored.slice(0, limit).map(({ place, s }) => ({
    name: place.name,
    kind: place.kind,
    lat: place.lat,
    lon: place.lon,
    score: s,
  }));
}

/**
 * GET /api/places?q=...
 * Returns the whole bundle's search results — the UI groups them as
 * Places; bus stops come from the existing /api/stops endpoint so the
 * page can combine both groups.
 */
export function handlePlaces(request) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const results = searchPlaces(q);
  return Response.json({
    q,
    results,
    attribution: placesData.attribution,
    license: placesData.license,
  });
}
