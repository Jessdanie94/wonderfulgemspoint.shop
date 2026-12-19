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

import csv
import json
import logging
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
import requests
from config import load_config
from dotenv import load_dotenv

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

AD_ACCOUNT_ID = "act_1826701051887144"
CSV_FIELDS = (
    "timestamp_utc",
    "campaign_name",
    "spend",
    "impressions",
    "clicks",
    "ctr",
    "cpc",
    "purchases",
)


def _purchase_count(actions: list[dict] | None) -> int | float:
    if not isinstance(actions, list):
        return 0

    counts = {}
    for action in actions:
        if not isinstance(action, dict):
            continue
        action_type = action.get("action_type")
        if action_type in {"purchase", "omni_purchase"}:
            try:
                counts[action_type] = float(action.get("value", 0))
            except (TypeError, ValueError):
                continue

    count = counts.get("purchase", counts.get("omni_purchase", 0))
    return int(count) if count.is_integer() else count


def _sync_insights() -> int:
    project_dir = Path.home() / "meta-project"
    load_dotenv(project_dir / ".env", override=False)
    token = os.getenv("META_ACCESS_TOKEN", "").strip()
    if not token:
        print(f"Insights sync skipped: META_ACCESS_TOKEN is missing from {project_dir / '.env'}.")
        return 0

    try:
        cfg = load_config()
        url = f"https://graph.facebook.com/{cfg.api_version}/{AD_ACCOUNT_ID}/insights"
        params = {
            "level": "campaign",
            "date_preset": "today",
            "fields": "campaign_name,spend,impressions,clicks,ctr,cpc,actions",
            "limit": 100,
            "access_token": token,
        }
        rows = []
        with requests.Session() as session:
            while url:
                payload = request_with_retry(
                    session, url, params, cfg.timeout_seconds, cfg.max_retries
                )
                if not isinstance(payload, dict):
                    raise ValueError("Meta returned an unexpected response.")
                if payload.get("error"):
                    error = payload["error"]
                    message = (
                        error.get("message", "Unknown API error")
                        if isinstance(error, dict)
                        else "Unknown API error"
                    )
                    print(f"Insights sync failed: {message}")
                    return 0

                page_rows = payload.get("data", [])
                if not isinstance(page_rows, list) or not all(
                    isinstance(row, dict) for row in page_rows
                ):
                    raise ValueError("Meta returned an unexpected insights result.")
                rows.extend(page_rows)
                paging = payload.get("paging") or {}
                if not isinstance(paging, dict):
                    raise ValueError("Meta returned unexpected pagination data.")
                url = paging.get("next")
                params = None

        timestamp = datetime.now(timezone.utc).isoformat()
        csv_path = project_dir / "ads_log.csv"
        project_dir.mkdir(parents=True, exist_ok=True)
        write_header = not csv_path.exists()
        with csv_path.open("a", newline="", encoding="utf-8") as output:
            writer = csv.DictWriter(output, fieldnames=CSV_FIELDS)
            if write_header:
                writer.writeheader()
            for row in rows:
                writer.writerow(
                    {
                        "timestamp_utc": timestamp,
                        "campaign_name": row.get("campaign_name", ""),
                        "spend": row.get("spend", ""),
                        "impressions": row.get("impressions", ""),
                        "clicks": row.get("clicks", ""),
                        "ctr": row.get("ctr", ""),
                        "cpc": row.get("cpc", ""),
                        "purchases": _purchase_count(row.get("actions")),
                    }
                )

        with (project_dir / "insights_latest.json").open("w", encoding="utf-8") as output:
            json.dump({"data": rows}, output, indent=2)

        total_spend = 0.0
        for row in rows:
            try:
                total_spend += float(row.get("spend", 0) or 0)
            except (TypeError, ValueError):
                continue
        print(
            f"Today's insights: {len(rows)} campaigns, "
            f"${total_spend:.2f} spend. Logged to {csv_path}."
        )
        return len(rows)
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "unknown"
        print(f"Insights sync failed: Meta API returned HTTP {status}.")
    except (requests.RequestException, ValueError, TypeError, OSError, RuntimeError) as exc:
        print(f"Insights sync failed: {type(exc).__name__}. Check the API response and local files.")
    return 0


def main() -> None:
    project_env = Path.home() / "meta-project" / ".env"
    load_dotenv(project_env, override=False)
    os.environ["META_AD_ACCOUNT_ID"] = AD_ACCOUNT_ID

    try:
        campaigns = fetch_all_campaigns()
        print(f"Campaign sync: {len(campaigns)} campaigns retrieved.")
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "unknown"
        print(f"Campaign sync failed: Meta API returned HTTP {status}.")
    except (requests.RequestException, ValueError, RuntimeError, AttributeError) as exc:
        print(f"Campaign sync failed: {type(exc).__name__}. Check credentials and connectivity.")

    _sync_insights()


if __name__ == "__main__":
    main()
