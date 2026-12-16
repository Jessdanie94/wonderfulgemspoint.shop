import sys as _sys, re as _re
class _RedactStream:
    def __init__(self, stream):
        self._s = stream
    def write(self, data):
        if isinstance(data, str):
            data = _re.sub(r"(access_token=|EAA)[A-Za-z0-9_.-]+", r"\1***REDACTED***", data)
        return self._s.write(data)
    def flush(self):
        return self._s.flush()
    def __getattr__(self, name):
        return getattr(self._s, name)
if not isinstance(_sys.stdout, _RedactStream):
    _sys.stdout = _RedactStream(_sys.stdout)
if not isinstance(_sys.stderr, _RedactStream):
    _sys.stderr = _RedactStream(_sys.stderr)

import builtins as _bi, re as _re
_orig_print = _bi.print
def print(*args, **kwargs):
    clean = [_re.sub(r"(access_token=|EAA)[A-Za-z0-9_.-]+", r"\1***REDACTED***", str(a)) for a in args]
    _orig_print(*clean, **kwargs)

import re as _re
def _redact(val):
    return _re.sub(r'(access_token=)[^&"\'\s]+', r'\1***REDACTED***', str(val))

import json
import logging
import sys
import time
from datetime import datetime, timezone
import requests
from config import load_config

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%SZ",
)

TRANSIENT_HTTP = {429, 500, 502, 503, 504}
META_RATE_LIMIT_CODES = {4, 17, 32, 613, 80004}

def request_with_retry(session: requests.Session, url: str, params: dict | None, timeout: int, max_retries: int) -> dict:
    for attempt in range(1, max_retries + 1):
        try:
            resp = session.get(url, params=params, timeout=timeout)
            payload = resp.json() if resp.content else {}

            if resp.ok:
                return payload

            error_code = payload.get("error", {}).get("code")
            if resp.status_code in TRANSIENT_HTTP or error_code in META_RATE_LIMIT_CODES:
                wait = min(2 ** attempt, 60)
                logging.warning(f"Transient API/rate-limit error (status={resp.status_code}, code={error_code}). Retrying in {wait}s ({attempt}/{max_retries})...")
                time.sleep(wait)
                continue

            resp.raise_for_status()
        except (requests.Timeout, requests.ConnectionError) as exc:
            if attempt == max_retries:
                raise
            wait = min(2 ** attempt, 60)
            logging.warning(f"Network error: {exc}. Retrying in {wait}s ({attempt}/{max_retries})...")
            time.sleep(wait)

    raise RuntimeError("Exceeded maximum retry attempts against Meta Graph API")

def fetch_all_campaigns() -> list[dict]:
    cfg = load_config()
    url = f"https://graph.facebook.com/{cfg.api_version}/{cfg.ad_account_id}/campaigns"
    params = {
        "fields": "id,name,status,effective_status,objective,updated_time",
        "limit": 100,
        "access_token": cfg.access_token,
    }

    campaigns = []
    with requests.Session() as session:
        while url:
            data = request_with_retry(session, url, params, cfg.timeout_seconds, cfg.max_retries)
            campaigns.extend(data.get("data", []))
            url = data.get("paging", {}).get("next")
            params = None  # 'next' URL already includes query parameters

    return campaigns

if __name__ == "__main__":
    try:
        items = fetch_all_campaigns()
        summary = {
            "synced_at_utc": datetime.now(timezone.utc).isoformat(),
            "campaign_count": len(items),
            "campaigns": items,
        }
        logging.info(f"Sync succeeded: {len(items)} campaigns retrieved.")
        print(json.dumps(summary, indent=2))
    except Exception as err:
        logging.error(f"Sync failed: {err}")
        sys.exit(1)

# --- Automated Daily Insights Sync ---
def _sync_insights():
    import os, json, urllib.request, urllib.parse
    for line in open(os.path.expanduser("~/meta-project/.env")):
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.strip().split("=", 1)
            os.environ.setdefault(k, v.strip("\"\x27"))
    if not os.getenv("META_ACCESS_TOKEN") and os.path.exists(".env"):
        for line in open(".env"):
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.strip().split("=", 1)
                os.environ.setdefault(k, v.strip("\"\x27"))
    token = os.getenv("META_ACCESS_TOKEN")
    ad_id = os.getenv("META_AD_ACCOUNT_ID")
    if not token or not ad_id:
        return
    params = urllib.parse.urlencode({
        "level": "campaign",
        "date_preset": "last_7d",
        "time_increment": "1",
        "fields": "campaign_id,campaign_name,spend,impressions,clicks,ctr,cpc,frequency,actions,purchase_roas",
        "limit": "100",
        "access_token": token,
    })
    url = f"https://graph.facebook.com/v21.0/{ad_id}/insights?{params}"
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            data = json.loads(r.read().decode())
        with open("insights_latest.json", "w") as out:
            json.dump(data, out, indent=2)
        rows = data.get("data", [])
        total_spend = sum(float(x.get("spend", 0)) for x in rows)
        print(f"[INSIGHTS] Synced {len(rows)} daily campaign rows (7d spend: ${total_spend:.2f})")
    except Exception as e:
        err = str(e).replace(token, "***REDACTED***")
        print(f"[INSIGHTS ERROR] {err}")

if __name__ == "__main__":
    _sync_insights()
