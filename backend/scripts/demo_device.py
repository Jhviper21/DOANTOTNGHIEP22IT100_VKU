"""Send clearly synthetic readings to the local dashboard for demonstrations."""

import argparse
import json
import random
import time
from datetime import datetime, timezone
from urllib.error import URLError
from urllib.request import Request, urlopen


ACTIVITIES = ["STANDING", "WALKING", "SITTING", "LYING"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", default="http://127.0.0.1:8000", help="Backend URL")
    parser.add_argument("--device-id", default="demo-sim-01", help="Synthetic device ID")
    parser.add_argument("--interval", type=float, default=5.0, help="Seconds between readings")
    args = parser.parse_args()
    tick = 0
    battery = 94.0
    print(f"Synthetic device {args.device_id}; stop with Ctrl+C. These values are not real measurements.")
    try:
        while True:
            fall = tick > 0 and tick % 12 == 0
            activity = "FALL" if fall else ACTIVITIES[(tick // 3) % len(ACTIVITIES)]
            battery = max(10.0, battery - random.uniform(0.0, 0.15))
            payload = {
                "device_id": args.device_id,
                "recorded_at": datetime.now(timezone.utc).isoformat(),
                "activity": activity,
                "fall_detected": fall,
                "heart_rate": round(random.uniform(66, 96), 1),
                "spo2": round(random.uniform(95, 99), 1),
                "battery_percent": round(battery, 1),
                "rssi": random.randint(-72, -48),
            }
            request = Request(
                f"{args.api.rstrip('/')}/api/v1/telemetry",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urlopen(request, timeout=5) as response:
                    print(f"{response.status} · {activity} · synthetic reading sent")
            except (URLError, TimeoutError) as error:
                print(f"Backend unavailable: {error}")
            tick += 1
            time.sleep(max(1.0, args.interval))
    except KeyboardInterrupt:
        print("\nSynthetic device stopped.")


if __name__ == "__main__":
    main()
