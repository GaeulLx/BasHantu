// Bas Hantu — fare engine. Pure functions over data/fares.json.
//
// Profiles are what the user selected, never a claim of eligibility:
// the UI labels every fare as an estimate with the last-checked date.
// No fare data for a route => null, and the page shows "no fare data"
// instead of inventing a number.

import fareData from "../data/fares.json" with { type: "json" };

export const PROFILES = fareData.profiles;

/** Find the fare record for a (boarding, alight, route) journey. */
export function findFare(boardingStopId, alightStopId, routeId) {
  return (
    fareData.fares.find(
      (f) =>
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
    normal_fare: fare.normal_fare,
    normal_fare_note: fare.normal_fare_note ?? null,
    amount,
    saved: Math.round((fare.normal_fare - amount) * 100) / 100,
    basis,
    payment: fare.payment,
    source: fare.source,
    last_checked: fare.last_checked,
    verification: profile.verification?.status ?? "unverified",
    verification_note: profile.verification?.note ?? null,
    estimate_note: "Estimate — check Rapid KL for official fares.",
  };
}

/** GET /api/fares?profile=standard — profiles + T815 KK10->Phileo fare. */
export function handleFares(request) {
  const url = new URL(request.url);
  const profileId = url.searchParams.get("profile") || "standard";
  // The app's single journey for now: T815 KK10 -> Phileo.
  const result = computeFare(
    profileId,
    "12000801",
    "12000750",
    "T815"
  );
  if (!result) {
    return Response.json(
      {
        profiles: Object.entries(PROFILES).map(([id, p]) => ({
          id,
          label: p.label,
          description: p.description,
        })),
        fare: null,
        note: "No fare data for this journey yet.",
      },
      { status: 200 }
    );
  }
  return Response.json({
    profiles: Object.entries(PROFILES).map(([id, p]) => ({
      id,
      label: p.label,
      description: p.description,
      verification: p.verification?.status ?? "unverified",
    })),
    fare: result,
    notes: fareData.notes,
  });
}
