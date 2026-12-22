import { z } from 'zod';
import { idSchema, timestampSchema } from './common.ts';

export const USD_MICROS = 1_000_000;
export const microsSchema = z.number().int().nonnegative();

/** Convert an existing USD setting or measurement at the ledger's precision. */
export function usdMicros(usd: number): number {
  return microsSchema.parse(Math.round(usd * USD_MICROS));
}

const ratesShape = {
  input_rate_micros: microsSchema,
  output_rate_micros: microsSchema,
  tool_rate_micros: microsSchema,
  minimum_micros: microsSchema,
};

export const priceRatesSchema = z.strictObject(ratesShape);

export const priceVersionInputSchema = z
  .strictObject({
    operation_id: idSchema,
    provider: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    model: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((value) => value !== 'auto'),
    units_per_rate: z.number().int().positive(),
    ...ratesShape,
    valid_from: timestampSchema,
    valid_until: timestampSchema.nullable(),
    currency: z.enum(['USD', 'EUR']),
    fx: z
      .strictObject({
        usd_micros_per_eur: microsSchema.positive(),
        quoted_at: timestampSchema,
        source: z.string().trim().min(1).max(400),
      })
      .nullable(),
  })
  .refine((price) => (price.currency === 'EUR') === (price.fx !== null), {
    path: ['fx'],
    message: 'EUR requires a fixed USD exchange rate.',
  })
  .refine(
    (price) => !price.valid_until || Date.parse(price.valid_until) > Date.parse(price.valid_from),
    {
      path: ['valid_until'],
      message: 'The validity interval must be increasing.',
    },
  );

export type PriceVersionInput = z.infer<typeof priceVersionInputSchema>;

export const costPreviewInputSchema = z.strictObject({
  card_id: idSchema,
  input_units: microsSchema.optional(),
  output_units: microsSchema.optional(),
  tool_units: microsSchema.optional(),
});

export interface CostPreview {
  strict: boolean;
  price_version_id: string | null;
  estimate_micros: number | null;
  ceiling_micros: number | null;
  reason: 'unpriced' | 'unbounded' | 'insufficient' | 'blocked' | null;
  valid_until: string | null;
  held_micros: number;
  charged_micros: number;
  available_micros: number | null;
  model_selection?: {
    executor: string;
    model: string | null;
    rule: 'manual' | 'configured' | 'documentation' | 'style' | 'complex' | 'default';
    rule_index: number | null;
    tier: 'small' | 'default' | 'strong' | null;
    alternatives: string[];
    independent_review: boolean;
    blocked: boolean;
  };
}
