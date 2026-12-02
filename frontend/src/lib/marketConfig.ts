/**
 * Global feature flag controlling whether US market (NASDAQ/NYSE) sections are visible in the UI.
 * Set NEXT_PUBLIC_ENABLE_US_MARKET="true" (or change this default) anytime to re-enable US markets.
 */
export const ENABLE_US_MARKET = process.env.NEXT_PUBLIC_ENABLE_US_MARKET === "true";
