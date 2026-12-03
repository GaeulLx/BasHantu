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
 * The long-way-round check: a bus ride that massively exceeds the
 * straight-line walk should not earn a green Wait verdict.
 * busSec > 2x walkSec AND busSec - walkSec > 15 min => long way round.
 */
export function isLongWayRound(busSec, walkSec) {
  if (busSec == null || walkSec == null) return false;
  return busSec > 2 * walkSec && busSec - walkSec > 15 * 60;
}
