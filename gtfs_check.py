"""Fetch Rapid Bus KL GTFS realtime + static feeds and cross-check them.

Reports:
- number of vehicles in the live feed
- field coverage counts across all vehicles (route_id, trip_id, timestamp,
  current_stop_sequence, vehicle.id)
- vehicle timestamp age stats vs the feed header timestamp
- match rate of live trip_ids against trips.txt in the static GTFS,
  and how many live route_ids exist in routes.txt
- files in the static GTFS zip, stops.txt lat/lon presence,
  fare_attributes.txt / fare_rules.txt contents
"""

import csv
import io
import statistics
import zipfile

import requests
from google.transit import gtfs_realtime_pb2

REALTIME_URL = (
    "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana"
    "?category=rapid-bus-kl"
)
STATIC_URL = (
    "https://api.data.gov.my/gtfs-static/prasarana"
    "?category=rapid-bus-kl"
)

STALE_THRESHOLD_SEC = 300


def read_gtfs_txt(zf: zipfile.ZipFile, name: str):
    """Decode a GTFS txt file and return csv.DictReader rows."""
    text = zf.read(name).decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text)))


def main() -> None:
    # ---- Realtime feed ----
    resp = requests.get(REALTIME_URL, timeout=60)
    resp.raise_for_status()

    feed = gtfs_realtime_pb2.FeedMessage()
    feed.ParseFromString(resp.content)

    print(f"Feed header: timestamp={feed.header.timestamp}, incrementality={feed.header.incrementality}")
    vehicles = [e for e in feed.entity if e.HasField("vehicle")]
    print(f"Total entities: {len(feed.entity)}, vehicle entities: {len(vehicles)}")
    print()

    if not vehicles:
        print("No vehicle entities in the feed; nothing to report for live data.")
    else:
        # Fields on a sample vehicle
        sample = vehicles[0].vehicle
        print("=== Sample vehicle entity ===")
        print(f"id: {vehicles[0].id}")
        if sample.trip.trip_id:
            print(f"trip_id:        {sample.trip.trip_id}")
            print(f"trip route_id:  {sample.trip.route_id}")
            print(f"trip start_date:{sample.trip.start_date}")
            print(f"trip start_time:{sample.trip.start_time}")
            print(f"trip schedule_relationship: {sample.trip.schedule_relationship}")
        if sample.HasField("current_stop_sequence"):
            print(f"current_stop_sequence: {sample.current_stop_sequence}")
        if sample.HasField("timestamp"):
            print(f"timestamp:      {sample.timestamp}")
        if sample.HasField("vehicle"):
            v = sample.vehicle
            print(f"vehicle.id:     {v.id}")
            print(f"vehicle.label:  {v.label}")
        if sample.HasField("position"):
            p = sample.position
            print(
                "position:       lat={:.5f}, lon={:.5f}, bearing={}, speed={}".format(
                    p.latitude, p.longitude,
                    p.bearing if p.HasField("bearing") else None,
                    p.speed if p.HasField("speed") else None,
                )
            )
        print()

        # Field coverage across ALL vehicles
        n = len(vehicles)
        coverage = {
            "trip_id": sum(1 for e in vehicles if e.vehicle.trip.trip_id),
            "route_id": sum(1 for e in vehicles if e.vehicle.trip.route_id),
            "timestamp": sum(1 for e in vehicles if e.vehicle.HasField("timestamp")),
            "current_stop_sequence": sum(
                1 for e in vehicles if e.vehicle.HasField("current_stop_sequence")),
            "vehicle.id": sum(1 for e in vehicles if e.vehicle.HasField("vehicle")
                              and e.vehicle.vehicle.id),
        }
        print(f"=== Field coverage across all {n} vehicles ===")
        for field, count in coverage.items():
            print(f"  {field:24s} {count:4d} / {n}")
        print()

        # Vehicle timestamp age vs feed header timestamp
        header_ts = feed.header.timestamp
        ages = [header_ts - e.vehicle.timestamp for e in vehicles
                if e.vehicle.HasField("timestamp")]
        if ages:
            stale = sum(1 for a in ages if a > STALE_THRESHOLD_SEC)
            print(f"=== Vehicle timestamp age vs feed header (header={header_ts}) ===")
            print(f"  min: {min(ages)}s, median: {statistics.median(ages)}s, "
                  f"max: {max(ages)}s")
            print(f"  older than {STALE_THRESHOLD_SEC}s: {stale} / {len(ages)}")
        else:
            print("No vehicle timestamps present; cannot compute age stats.")
        print()

    # Live trip/route sets (empty if feed has no vehicles)
    live_trips = {e.vehicle.trip.trip_id for e in vehicles if e.vehicle.trip.trip_id}
    live_routes = {e.vehicle.trip.route_id for e in vehicles if e.vehicle.trip.route_id}
    print(f"Vehicles with non-empty trip_id: "
          f"{sum(1 for e in vehicles if e.vehicle.trip.trip_id)} / {len(vehicles)}")
    print(f"Unique live trip_ids: {len(live_trips)}")
    print(f"Unique live route_ids: {len(live_routes)}")
    print()

    # ---- Static feed ----
    print(f"Downloading static GTFS: {STATIC_URL}")
    sresp = requests.get(STATIC_URL, timeout=120)
    sresp.raise_for_status()
    print(f"Downloaded {len(sresp.content):,} bytes "
          f"(content-type: {sresp.headers.get('content-type')})")

    zf = zipfile.ZipFile(io.BytesIO(sresp.content))
    names = zf.namelist()
    print(f"\n=== Files in static GTFS zip ({len(names)}) ===")
    for n in sorted(names):
        print(f"  {n}  ({zf.getinfo(n).file_size:,} bytes)")

    # trips.txt
    trips = read_gtfs_txt(zf, "trips.txt")
    static_trips = {r["trip_id"] for r in trips if r.get("trip_id")}
    print(f"\ntrips.txt: {len(trips)} rows, {len(static_trips)} unique trip_ids")
    print(f"trips.txt columns: {list(trips[0].keys()) if trips else '(empty)'}")

    matched_trips = live_trips & static_trips
    match_rate = (100 * len(matched_trips) / len(live_trips)) if live_trips else 0.0
    print(f"\nLive trip_ids found in trips.txt: {len(matched_trips)} / {len(live_trips)} "
          f"({match_rate:.1f}%)")

    # routes.txt
    routes = read_gtfs_txt(zf, "routes.txt")
    static_routes = {r["route_id"] for r in routes if r.get("route_id")}
    print(f"routes.txt: {len(routes)} routes, columns: "
          f"{list(routes[0].keys()) if routes else '(empty)'}")
    matched_routes = live_routes & static_routes
    route_rate = (100 * len(matched_routes) / len(live_routes)) if live_routes else 0.0
    print(f"Live route_ids found in routes.txt: {len(matched_routes)} / "
          f"{len(live_routes)} ({route_rate:.1f}%)")

    # stops.txt lat/lon
    if "stops.txt" in names:
        stops = read_gtfs_txt(zf, "stops.txt")
        cols = list(stops[0].keys()) if stops else []
        lat_ok = any(r.get("stop_lat", "").strip() for r in stops[:4])
        lon_ok = any(r.get("stop_lon", "").strip() for r in stops[:4])
        print(f"\nstops.txt: {len(stops)} stops")
        print(f"stops.txt columns: {cols}")
        print(f"stops.txt has stop_lat/stop_lon populated: {lat_ok and lon_ok}")
        if stops:
            print(f"  first stop: {stops[0]}")
    else:
        print("\nstops.txt NOT present in zip")

    # fare files
    for fname in ("fare_attributes.txt", "fare_rules.txt"):
        print()
        if fname in names:
            rows = read_gtfs_txt(zf, fname)
            print(f"=== {fname} ({len(rows)} data rows) ===")
            for r in rows[:10]:
                print(f"  {r}")
            if len(rows) > 10:
                print(f"  ... ({len(rows) - 10} more rows)")
        else:
            print(f"{fname}: NOT present in zip")


if __name__ == "__main__":
    main()
