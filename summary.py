import json, os, sys

path = os.path.expanduser("~/meta-project/insights_latest.json")
if not os.path.exists(path):
    print("No insights_latest.json found yet. Run: python3 meta_client.py")
    raise SystemExit(1)

rows = json.load(open(path)).get("data", [])
if not rows:
    print("No active spend/insights rows in the last 7 days.")
    raise SystemExit(0)

def get_action(row, types):
    for item in row.get("actions", []):
        if item.get("action_type") in types:
            return int(float(item.get("value", 0)))
    return 0

def get_roas(row):
    vals = [float(item.get("value", 0)) for item in row.get("purchase_roas", [])]
    return max(vals) if vals else 0.0

PURCHASE_TYPES = {"purchase", "offsite_conversion.fb_pixel_purchase", "omni_purchase"}
ATC_TYPES = {"add_to_cart", "offsite_conversion.fb_pixel_add_to_cart", "omni_add_to_cart"}

if "--daily" in sys.argv:
    print("=== DAILY CAMPAIGN BREAKDOWN ===")
    for r in sorted(rows, key=lambda x: (x.get("date_start", ""), x.get("campaign_name", ""))):
        dt = r.get("date_start", "N/A")
        name = r.get("campaign_name", "Unknown")[:18]
        spend = float(r.get("spend", 0))
        clicks = int(r.get("clicks", 0))
        atc = get_action(r, ATC_TYPES)
        purch = get_action(r, PURCHASE_TYPES)
        roas = get_roas(r)
        cpa = f"${spend / purch:5.2f}" if purch else "  N/A "
        cvr = (purch / clicks * 100) if clicks else 0.0
        print(f"{dt} | {name:18} | ${spend:6.2f} | {clicks:3d} clk | {atc:2d} ATC | {purch:2d} Buy | CPA {cpa} | CVR {cvr:4.1f}% | ROAS {roas:4.2f}x")
    raise SystemExit(0)

by_camp = {}
for r in rows:
    name = r.get("campaign_name", "Unknown")
    c = by_camp.setdefault(name, {"spend": 0.0, "clicks": 0, "impr": 0, "freq": 0.0, "atc": 0, "purch": 0, "rev": 0.0})
    spend = float(r.get("spend", 0))
    roas = get_roas(r)
    c["spend"] += spend
    c["clicks"] += int(r.get("clicks", 0))
    c["impr"] += int(r.get("impressions", 0))
    c["freq"] = max(c["freq"], float(r.get("frequency", 0)))
    c["atc"] += get_action(r, ATC_TYPES)
    c["purch"] += get_action(r, PURCHASE_TYPES)
    c["rev"] += spend * roas

print("=== 7-DAY CAMPAIGN SUMMARY ===")
for name, m in by_camp.items():
    cpc = (m["spend"] / m["clicks"]) if m["clicks"] else 0.0
    ctr = (m["clicks"] / m["impr"] * 100) if m["impr"] else 0.0
    cpa = f"${m['spend'] / m['purch']:.2f}" if m["purch"] else "N/A"
    cvr = (m["purch"] / m["clicks"] * 100) if m["clicks"] else 0.0
    tot_roas = (m["rev"] / m["spend"]) if m["spend"] else 0.0
    alert = " [HIGH FREQ >3.0]" if m["freq"] > 3.0 else ""
    print(f"- {name[:24]}: ${m['spend']:.2f} | {m['clicks']} clk | CPC ${cpc:.2f} | CTR {ctr:.2f}% | {m['atc']} ATC | {m['purch']} Buy | CPA {cpa} | CVR {cvr:.1f}% | ROAS {tot_roas:.2f}x{alert}")
