import json, os, sys

path = os.path.expanduser("~/meta-project/insights_latest.json")
if not os.path.exists(path):
    print("No insights_latest.json found yet. Run: python3 meta_client.py")
    raise SystemExit(1)

rows = json.load(open(path)).get("data", [])
if not rows:
    print("No active spend/insights rows in the last 7 days.")
    raise SystemExit(0)

if "--daily" in sys.argv:
    print("=== DAILY CAMPAIGN BREAKDOWN ===")
    for r in sorted(rows, key=lambda x: (x.get("date_start", ""), x.get("campaign_name", ""))):
        dt = r.get("date_start", "N/A")
        name = r.get("campaign_name", "Unknown")[:24]
        spend = float(r.get("spend", 0))
        clicks = int(r.get("clicks", 0))
        ctr = float(r.get("ctr", 0))
        freq = float(r.get("frequency", 0))
        print(f"{dt} | {name:24} | ${spend:6.2f} | {clicks:3d} clicks | CTR {ctr:5.2f}% | Freq {freq:4.2f}")
    raise SystemExit(0)

by_camp = {}
for r in rows:
    name = r.get("campaign_name", "Unknown")
    c = by_camp.setdefault(name, {"spend": 0.0, "clicks": 0, "impr": 0, "freq": 0.0, "days": 0})
    c["spend"] += float(r.get("spend", 0))
    c["clicks"] += int(r.get("clicks", 0))
    c["impr"] += int(r.get("impressions", 0))
    c["freq"] = max(c["freq"], float(r.get("frequency", 0)))
    c["days"] += 1

print("=== 7-DAY CAMPAIGN SUMMARY ===")
for name, m in by_camp.items():
    cpc = (m["spend"] / m["clicks"]) if m["clicks"] else 0.0
    ctr = (m["clicks"] / m["impr"] * 100) if m["impr"] else 0.0
    alert = " [HIGH FREQ >3.0]" if m["freq"] > 3.0 else ""
    print(f"- {name[:32]}: ${m['spend']:.2f} | {m['clicks']} clicks | CPC ${cpc:.2f} | CTR {ctr:.2f}% | Max Freq {m['freq']:.2f}{alert}")
