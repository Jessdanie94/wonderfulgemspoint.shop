import requests
from config import META_ACCESS_TOKEN, META_API_VERSION, META_AD_ACCOUNT_ID

BASE_URL = f"https://graph.facebook.com/{META_API_VERSION}"

def fetch_campaigns():
    if not META_ACCESS_TOKEN or not META_AD_ACCOUNT_ID:
        raise ValueError("Missing META_ACCESS_TOKEN or META_AD_ACCOUNT_ID")
    url = f"{BASE_URL}/{META_AD_ACCOUNT_ID}/campaigns"
    params = {
        "fields": "id,name,status,objective",
        "access_token": META_ACCESS_TOKEN,
    }
    resp = requests.get(url, params=params, timeout=30)
    resp.raise_for_status()
    return resp.json()

if __name__ == "__main__":
    print(fetch_campaigns())
