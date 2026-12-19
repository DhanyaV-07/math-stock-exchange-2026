/**
 * Converts a currency amount to integer minor units (paise/cents)
 * to avoid floating-point rounding bugs in investment cap checks.
 */
function toMinorUnits(amount: number): number {
  return Math.round(amount * 100);
}

/**
 * Returns floor(B / P0), clamped to 0 when balance is zero, negative,
 * or insufficient to afford one share.
 */
export function computeMaxShares(balance: number, openingPrice: number): number {
  if (!Number.isFinite(balance) || !Number.isFinite(openingPrice)) return 0;
  const balanceUnits = toMinorUnits(balance);
  const priceUnits = toMinorUnits(openingPrice);
  if (balanceUnits <= 0 || priceUnits <= 0) return 0;
  return Math.floor(balanceUnits / priceUnits);
}

export interface ShareValidationResult {
  valid: boolean;
  maxShares: number;
  error?: string;
}

export function validateShareAllocation(params: {
  balance: number;
  openingPrice: number;
  shares: number;
}): ShareValidationResult {
  const { balance, openingPrice, shares } = params;
  const maxShares = computeMaxShares(balance, openingPrice);

  if (!Number.isInteger(shares) || shares < 0) {
    return {
      valid: false,
      maxShares,
      error: 'Number of shares must be a non-negative whole integer.',
    };
  }

  if (toMinorUnits(balance) <= 0 && shares > 0) {
    return {
      valid: false,
      maxShares: 0,
      error:
        'Your balance is zero or negative. Enter 0 shares to submit a prediction for accuracy bonuses.',
    };
  }

  if (shares > maxShares) {
    return {
      valid: false,
      maxShares,
      error: `Investment exceeds your available capital. Maximum affordable shares: ${maxShares}.`,
    };
  }

  const costUnits = shares * toMinorUnits(openingPrice);
  if (costUnits > Math.max(0, toMinorUnits(balance))) {
    return {
      valid: false,
      maxShares,
      error: `Investment exceeds your available capital. Maximum affordable shares: ${maxShares}.`,
    };
  }

  return { valid: true, maxShares };
}