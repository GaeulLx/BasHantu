// Bas Hantu — featured routes: the routes the app deep-dives in My Bus.
//
// Each entry declares how to read its static data (D1 app_config key +
// feed category), how its ghost rule works (fixed-trip for mrtfeeder's
// timetabled routes, headway for KL's frequency-based routes), and the
// common chip pairs. The stop-pair view is generalised: any two stops on
// the route, with loop wrapping via stop_sequence (stops may repeat).

export const FEATURED_ROUTES = {
  t815: {
    key: "t815",
    displayId: "T815",
    configKey: "t815_static",
    category: "rapid-bus-mrtfeeder",
    liveRouteId: "T815",
    ghostRule: "fixed-trip", // scheduled trip X seen live near its time?
    chips: [
      { label: "KK10 → Phileo", from: "KOLEJ KEDIAMAN KESEPULUH", to: "MRT PHILEO DAMANSARA PINTU A" },
      { label: "Phileo → KK10", from: "MRT PHILEO DAMANSARA PINTU A", to: "KOLEJ KEDIAMAN KESEPULUH" },
    ],
    fareProfile: "standard",
  },
  t789: {
    key: "t789",
    displayId: "T789",
    configKey: "t789_static",
    category: "rapid-bus-kl",
    liveRouteId: "T7890",
    ghostRule: "headway", // expected in service = loop duration / headway
    chips: [
      { label: "LRT Universiti → Perpustakaan UM", from: "KL1440 LRT UNIVERSITI (TIMUR)", to: "KL1109 PERPUSTAKAAN UM" },
      { label: "LRT Universiti → KD Pertama", from: "KL1440 LRT UNIVERSITI (TIMUR)", to: "KL1103 KOLEJ KEDIAMAN PERTAMA UM" },
      { label: "Perpustakaan UM → LRT Universiti", from: "KL1109 PERPUSTAKAAN UM", to: "KL1440 LRT UNIVERSITI (TIMUR)" },
    ],
    fareProfile: null, // no verified fare source yet — stays unverified
  },
};

/**
 * Scheduled ride time from `fromSeq` forward to the NEXT occurrence of
 * `toSeq` on a loop pattern (stops may repeat; stop 1 often == last stop).
 * offs: per-stop offsets from trip start. Returns seconds or null.
 */
export function loopRideSec(offs, fromSeq, toSeq) {
  const n = offs.length;
  if (fromSeq < 1 || toSeq < 1 || fromSeq > n || toSeq > n) return null;
  if (toSeq > fromSeq) return offs[toSeq - 1] - offs[fromSeq - 1];
  // wrap: from stop forward to pattern end, then from start to to-stop
  return offs[n - 1] - offs[fromSeq - 1] + (toSeq === 1 ? 0 : offs[toSeq - 1]);
}

/**
 * Parse an HH:MM deadline against the current time-of-day.
 * A deadline earlier than now is "tomorrow" ONLY when it reads as just
 * after midnight (e.g. "00:30" typed at 23:40) — early-morning times
 * while it's still late evening. Any other past time is genuinely in
 * the past: return { past: true } so the caller shows a clear message
 * instead of wrapping it +24h and issuing a false verdict.
 * Returns { sec, past } or null for unparseable input.
 */
export function parseDeadlineSec(value, nowSecOfDay) {
  if (!/^\d{1,2}:\d{2}$/.test(value ?? "")) return null;
  const [h, m] = value.split(":").map(Number);
  if (h > 23 || m > 59) return null;
  let sec = h * 3600 + m * 60;
  if (sec < nowSecOfDay) {
    const earlyMorning = sec < 5 * 3600;        // 00:00–04:59
    const lateEvening = nowSecOfDay >= 20 * 3600; // 20:00–23:59
    if (earlyMorning && lateEvening) {
      sec += 86400; // "00:30" at 23:40 means tomorrow
    } else {
      return { sec, past: true };
    }
  }
  return { sec, past: false };
}

/**
 * The long-way-round check: a bus ride that massively exceeds the
 * straight-line walk should not earn a green Wait verdict.
 * busSec > 2x walkSec AND busSec - walkSec > 15 min => long way round.
 */
export function isLongWayRound(busSec, walkSec) {
  if (busSec == null || walkSec == null) return false;
  return busSec > 2 * walkSec && busSec - walkSec > 15 * 60;
}

/**
 * TUNABLE thresholds for the T789 gap rule (minutes).
 * A 15-min headway route: a bus passes the boarding stop roughly every
 * 15 min. NORMAL = comfortably within headway; CHECK = late but plausible
 * (traffic, GPS sampling); beyond that = Not detected.
 */
export const GAP_RULE = {
  normalMin: 15,   // <= 15 min since last bus passed: normal
  checkMin: 30,    // <= 30 min: check (late / possible ghost)
  recorderGapMin: 5, // no successful poll in 5 min = Insufficient data
};

/**
 * Position of a live vehicle along a route's stop sequence, 0..n-1,
 * by nearest-stop index. Used to detect "bus passed the boarding stop"
 * across consecutive snapshots.
 */
export function nearestStopIndex(stops, lat, lon) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < stops.length; i++) {
    const dx = stops[i].lat - lat, dy = (stops[i].lon - lon) * 0.9986;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/**
 * The T789 gap rule: time since the last observed bus PASSED the
 * boarding stop, using progress along the route across consecutive
 * snapshots. A bus "passes" the boarding stop when it is observed at or
 * just before the boarding index and later observed beyond it (or its
 * sighting ends while beyond it).
 *
 * sightings: array of {ts, vehicleId, idx, routeTotal} in time order.
 * boardingIdx: 0-based stop index of the boarding stop.
 * loopSec: loop duration, for the wrap case (idx jumps from high back
 * to low = a new lap: that also counts as passing stop 0 area).
 * Returns the ts of the most recent pass event, or null.
 */
export function lastPassTs(sightings, boardingIdx, loopSec = null) {
  if (!sightings || sightings.length === 0) return null;
  // group by vehicle
  const byVehicle = new Map();
  for (const s of sightings) {
    if (!byVehicle.has(s.vehicleId)) byVehicle.set(s.vehicleId, []);
    byVehicle.get(s.vehicleId).push(s);
  }
  let lastPass = null;
  const n = boardingIdx + 1; // route length proxy for wrap detection
  for (const [vid, list] of byVehicle) {
    let prevIdx = null;
    for (const s of list) {
      if (prevIdx != null) {
        const advanced = s.idx - prevIdx;
        // forward progress crossing the boarding stop (with wrap: a
        // jump from late indices to early indices = new lap passing stop 0)
        const wrapped = prevIdx > s.idx && prevIdx - s.idx > 0;
        if ((prevIdx <= boardingIdx && s.idx > boardingIdx) ||
            (wrapped && boardingIdx === 0)) {
          if (lastPass == null || s.ts > lastPass) lastPass = s.ts;
        }
      }
      prevIdx = s.idx;
    }
    // bus seen AT the boarding index also counts as a pass (it's there)
    if (list.some((s) => s.idx === boardingIdx)) {
      const there = list.filter((s) => s.idx === boardingIdx).pop().ts;
      if (lastPass == null || there > lastPass) lastPass = there;
    }
  }
  return lastPass;
}

/**
 * Classify the gap rule result.
 * lastPassMin: minutes since the last bus passed the boarding stop
 * (null = none seen in the window). recorderFresh: bool.
 * Returns { status, note } with status in
 * Detected / Delayed / Not detected / Insufficient data.
 */
export function classifyGap(lastPassMin, recorderFresh, rule = GAP_RULE) {
  if (!recorderFresh) {
    return { status: "Insufficient data", note: "Recorder gap — live data unavailable, timetable only." };
  }
  if (lastPassMin == null) {
    return { status: "Not detected", note: `No bus seen passing this stop in the recorded window — could be a ghost, a GPS fault, or a schedule change (never cancelled).` };
  }
  if (lastPassMin <= rule.normalMin) {
    return { status: "Detected", note: `A bus passed ${Math.round(lastPassMin)} min ago — within the normal ${rule.normalMin}-min headway window.` };
  }
  if (lastPassMin <= rule.checkMin) {
    return { status: "Delayed", note: `Last bus passed ${Math.round(lastPassMin)} min ago — later than the usual headway; keep an eye on it.` };
  }
  return { status: "Not detected", note: `Last bus passed ${Math.round(lastPassMin)} min ago — well over the usual headway. No live bus right now.` };
}
