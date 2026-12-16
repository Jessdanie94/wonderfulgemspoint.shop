import os
from dataclasses import dataclass
from dotenv import load_dotenv

load_dotenv()

@dataclass(frozen=True)
class Config:
    access_token: str
    ad_account_id: str
    page_id: str
    api_version: str
    timeout_seconds: int
    max_retries: int

def load_config() -> Config:
    token = os.getenv("META_ACCESS_TOKEN", "").strip()
    ad_account = os.getenv("META_AD_ACCOUNT_ID", "").strip()
    page_id = os.getenv("META_PAGE_ID", "").strip()

    if not token or not ad_account:
        raise RuntimeError("Missing required credentials: META_ACCESS_TOKEN or META_AD_ACCOUNT_ID")

    if not ad_account.startswith("act_"):
        ad_account = f"act_{ad_account}"

    return Config(
        access_token=token,
        ad_account_id=ad_account,
        page_id=page_id,
        api_version=os.getenv("META_API_VERSION", "v22.0").strip(),
        timeout_seconds=int(os.getenv("META_API_TIMEOUT_SECONDS", "20")),
        max_retries=int(os.getenv("META_MAX_RETRIES", "5")),
    )
