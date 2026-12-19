import { evaluate } from 'mathjs';
import type { MarketPrediction } from '@/types/game';

export interface MathValidationResult {
  valid: boolean;
  evaluatedPrice: number | null;
  error?: string;
}

/**
 * Safely evaluates a mathematical expression in variable `t` using mathjs.
 * Never uses JavaScript eval().
 */
export function evaluateStockFunction(
  expression: string,
  tValue: number
): MathValidationResult {
  const cleaned = expression.trim();
  if (!cleaned) {
    return { valid: false, evaluatedPrice: null, error: 'Mathematical function is required.' };
  }

  try {
    const result = evaluate(cleaned, { t: tValue });
    if (typeof result !== 'number' || !Number.isFinite(result)) {
      return {
        valid: false,
        evaluatedPrice: null,
        error: 'Function did not evaluate to a finite real number at the target period.',
      };
    }
    const rounded = Math.round(result * 100) / 100;
    return { valid: true, evaluatedPrice: rounded };
  } catch {
    return {
      valid: false,
      evaluatedPrice: null,
      error: 'Invalid mathematical expression. Use variable t (e.g., 2*t + 5, 2*t^2 - 11*t + 20).',
    };
  }
}

export function validateQuestionConsistency(params: {
  openingPrice: number;
  actualPrice: number;
  classification: MarketPrediction;
}): string | null {
  const { openingPrice, actualPrice, classification } = params;

  if (!Number.isFinite(openingPrice) || openingPrice <= 0) {
    return 'Opening price (P₀) must be greater than 0.';
  }
  if (!Number.isFinite(actualPrice)) {
    return 'Actual target stock price must be a valid number.';
  }
  if (classification === 'BOOM' && actualPrice <= openingPrice) {
    return 'BOOM requires the actual target price to be greater than the opening price (P₀).';
  }
  if (classification === 'CRASH' && actualPrice >= openingPrice) {
    return 'CRASH requires the actual target price to be less than the opening price (P₀).';
  }
  if (classification === 'STALE' && Math.abs(actualPrice - openingPrice) > 0.001) {
    return 'STALE represents a constant function: actual target price must equal the opening price (P₀).';
  }
  return null;
}