// Verified station connections. Bus legs are planned from GTFS; the rail
// segment is guidance, so it never supplies a live ETA or a deadline verdict.
import { haversineM } from "./nearby.js";

const KL_SENTRAL = { lat: 3.133649, lon: 101.685557 };
const KL_SENTRAL_CONNECTIONS = [
  {
    bus_stop_id: "12000750",
    line: "MRT Kajang Line",
    direction: "Kajang",
    board_station: "Phileo Damansara",
    alight_station: "Muzium Negara",
    final_walk: "Follow the pedestrian link to KL Sentral.",
  },
  {
    bus_stop_id: "1001833",
    line: "LRT Kelana Jaya Line",
    direction: "Gombak",
    board_station: "Universiti",
    alight_station: "KL Sentral",
  },
];

export function railConnectionsFor(lat, lon) {
  return haversineM(lat, lon, KL_SENTRAL.lat, KL_SENTRAL.lon) <= 450
    ? KL_SENTRAL_CONNECTIONS
    : [];
}
