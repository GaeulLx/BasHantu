// Bas Hantu — fare engine. Pure functions over data/fares.json.
//
// Profiles are what the user selected, never a claim of eligibility:
// the UI labels every fare as an estimate with the last-checked date.
// No fare data for a journey => null, and the page shows "no fare data"
// instead of inventing a number. No fare is ever invented here: exact
// (route, boarding, alight) stop triples only, same-stop records and
// placeholder records are rejected.

import fareData from "../data/fares.json" with { type: "json" };

export const PROFILES = fareData.profiles;

/**
 * The legacy default journey, declared in data (was hardcoded as
 * T815 KK10 -> Phileo). Used when /api/fares gets no explicit params.
 */
export const DEFAULT_JOURNEY = fareData.default_journey ?? null;

/**
 * Find the fare record for an exact (route, boarding, alight) journey.
 * Same-stop queries never match (a boarding stop cannot be an alight
 * stop), and records flagged placeholder are excluded from lookup.
 */
export function findFare(boardingStopId, alightStopId, routeId) {
  if (
    boardingStopId == null ||
    alightStopId == null ||
    routeId == null ||
    boardingStopId === alightStopId
  ) {
    return null;
  }
  return (
    fareData.fares.find(
      (f) =>
        !f.placeholder &&
        f.route_id === routeId &&
        f.boarding_stop_id === boardingStopId &&
        f.alight_stop_id === alightStopId
    ) ?? null
  );
}

/**
 * Compute the journey fare for a profile.
 * Returns null when there is no fare record for the journey.
 */
export function computeFare(profileId, boardingStopId, alightStopId, routeId) {
  const profile = PROFILES[profileId];
  if (!profile) return null;
  const fare = findFare(boardingStopId, alightStopId, routeId);
  if (!fare) return null;

  let amount;
  let basis;
  switch (profile.kind) {
    case "free":
      amount = 0;
      basis = "Rapid Mesra free rides";
      break;
    case "pass":
      amount = 0;
      basis = "MY50 unlimited pass";
      break;
    case "concession":
      amount = fare.concession_fare;
      basis = "50% concession";
      break;
    default:
      amount = fare.normal_fare;
      basis = "normal cashless fare";
  }

  return {
    profile: { id: profileId, label: profile.label, kind: profile.kind },
    route_id: fare.route_id,
    boarding_stop_id: fare.boarding_stop_id,
    alight_stop_id: fare.alight_stop_id,
    fare_type: fare.fare_type ?? null,
    normal_fare: fare.normal_fare,
    normal_fare_note: fare.normal_fare_note ?? null,
    amount,
    saved: Math.max(0, Math.round((fare.normal_fare - amount) * 100) / 100),
    basis,
    payment: fare.payment,
    source: fare.source,
    last_checked: fare.last_checked,
    verification: profile.verification?.status ?? "unverified",
    verification_note: profile.verification?.note ?? null,
    estimate_note: "Estimate — check Rapid KL for official fares.",
  };
}

/** Fare-bearing journey known to the data (for the "no fare" payload). */
function journeysList() {
  return fareData.fares
    .filter((f) => !f.placeholder && f.boarding_stop_id !== f.alight_stop_id)
    .map((f) => ({
      route_id: f.route_id,
      boarding_stop_id: f.boarding_stop_id,
      boarding_stop_name: f.boarding_stop_name,
      alight_stop_id: f.alight_stop_id,
      alight_stop_name: f.alight_stop_name,
    }));
}

/**
 * GET /api/fares?profile=standard&route=T815&boarding=12000801&alight=12000750
 *
 * Explicit route + boarding/alight stop ids are honoured as an exact
 * stop-pair lookup (no invented fares for unknown pairs). Without
 * them, the data-declared default journey is used (legacy T815
 * KK10 -> Phileo behaviour). An unknown profile is a 400, distinct
 * from a known profile on a journey with no fare data (200, fare:null).
 */
export function handleFares(request) {
  const url = new URL(request.url);
  const profileId = url.searchParams.get("profile") || "standard";

  const profilesPayload = Object.entries(PROFILES).map(([id, p]) => ({
    id,
    label: p.label,
    description: p.description,
    verification: p.verification?.status ?? "unverified",
  }));

  if (!Object.hasOwn(PROFILES, profileId)) {
    return Response.json(
      {
        error: "unknown profile",
        profile: profileId,
        profiles: profilesPayload,
      },
      { status: 400 }
    );
  }

  // explicit journey params, else the data-declared default journey.
  // Default only when ALL journey parameter names are absent; an
  // explicitly blank value (e.g. ?route=) is invalid, not a default.
  const hasRoute = url.searchParams.has("route");
  const hasBoarding = url.searchParams.has("boarding");
  const hasAlight = url.searchParams.has("alight");
  let routeId = url.searchParams.get("route");
  let boardingStopId = url.searchParams.get("boarding");
  let alightStopId = url.searchParams.get("alight");
  let legacyDefault = false;
  if (!hasRoute && !hasBoarding && !hasAlight && DEFAULT_JOURNEY) {
    routeId = DEFAULT_JOURNEY.route_id;
    boardingStopId = DEFAULT_JOURNEY.boarding_stop_id;
    alightStopId = DEFAULT_JOURNEY.alight_stop_id;
    legacyDefault = true;
  }

  // partial params (some but not all) are a client error, not a lookup
  if (!routeId || !boardingStopId || !alightStopId) {
    return Response.json(
      {
        error: "route, boarding and alight stop ids are all required " +
          "(or omit all three for the default journey)",
        profiles: profilesPayload,
        journeys: journeysList(),
      },
      { status: 400 }
    );
  }

  const result = computeFare(profileId, boardingStopId, alightStopId, routeId);
  const journey = {
    route_id: routeId,
    boarding_stop_id: boardingStopId,
    alight_stop_id: alightStopId,
    legacy_default: legacyDefault,
  };
  if (!result) {
    return Response.json(
      {
        profiles: profilesPayload,
        journey,
        fare: null,
        note: "No fare data for this journey yet.",
        journeys: journeysList(),
      },
      { status: 200 }
    );
  }
  return Response.json({
    profiles: profilesPayload,
    journey,
    fare: result,
    notes: fareData.notes,
  });
}
