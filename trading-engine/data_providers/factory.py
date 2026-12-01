"""Factory instantiating MarketDataProvider with mandatory production licensing enforcement."""

from __future__ import annotations

from typing import Any

from data_providers.base import MarketDataProvider
from data_providers.commercial_interfaces import (
    CommercialIndiaDataProvider,
    CommercialUSDataProvider,
    DevYahooDataProvider,
)
from data_providers.mock_provider import MockMarketDataProvider
from domain.errors import CommercialProviderPolicyError


def build_market_data_provider(
    provider_code: str,
    *,
    app_env: str = "development",
    **kwargs: Any,
) -> MarketDataProvider:
    """Build a MarketDataProvider and hard-block non-commercial providers in production."""
    code = provider_code.strip().lower()
    env = app_env.strip().lower()

    provider: MarketDataProvider
    if code == "mock":
        mock_kwargs = {
            k: v
            for k, v in kwargs.items()
            if k in {"simulate_outage", "outage_reason", "simulated_delay_seconds"}
        }
        provider = MockMarketDataProvider(**mock_kwargs)
    elif code in {"angelone", "smartapi"}:
        from data_providers.angelone_provider import AngelOneSmartAPIProvider

        angel_kwargs = {
            k: v
            for k, v in kwargs.items()
            if k in {"api_key", "client_code", "pin", "totp_secret", "jwt_token"}
        }
        provider = AngelOneSmartAPIProvider(**angel_kwargs)
    elif code in {"licensed_india", "kite", "upstox", "truedata"}:
        comm_kwargs = {k: v for k, v in kwargs.items() if k in {"api_key", "base_url"}}
        provider = CommercialIndiaDataProvider(**comm_kwargs)
    elif code in {"licensed_us", "polygon", "databento", "alpaca"}:
        comm_kwargs = {k: v for k, v in kwargs.items() if k in {"api_key", "base_url"}}
        provider = CommercialUSDataProvider(**comm_kwargs)
    elif code in {"dev_yahoo", "yahoo"}:
        provider = DevYahooDataProvider(app_env=env)
    else:
        raise ValueError(f"Unknown market data provider code: {provider_code!r}")

    if env == "production" and not provider.is_commercial_licensed:
        raise CommercialProviderPolicyError(
            f"Provider '{provider.provider_code}' is NOT commercially licensed and is prohibited in production."
        )
    return provider
