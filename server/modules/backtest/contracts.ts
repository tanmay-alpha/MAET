/**
 * Backtest V2 preset contracts.
 */

import { z } from "zod";

export const StrategyTypeSchema = z.enum([
  "SMA_CROSS", "EMA_CROSS", "RSI_REVERSAL", "MACD_CROSS",
  "DONCHIAN_BREAKOUT", "BOLLINGER_MEAN_REVERSION", "COMBINED_RULES",
]);
export type StrategyType = z.infer<typeof StrategyTypeSchema>;

const RiskConfigSchema = z.object({
  initialCapital: z.number().positive(),
  feeBps: z.number().min(0),
  slippageBps: z.number().min(0),
  positionSizePercent: z.number().min(1).max(100),
  maximumOpenPositions: z.number().int().min(1).max(100),
  stopLossPercent: z.number().positive().optional(),
  takeProfitPercent: z.number().positive().optional(),
  trailingStopPercent: z.number().positive().optional(),
});

const StrategyParamsSchema = z.object({
  type: StrategyTypeSchema,
  fastPeriod: z.number().int().positive().optional(),
  slowPeriod: z.number().int().positive().optional(),
  signalPeriod: z.number().int().positive().optional(),
  rsiPeriod: z.number().int().positive().optional(),
  rsiOversold: z.number().min(0).max(100).optional(),
  rsiOverbought: z.number().min(0).max(100).optional(),
  donchianPeriod: z.number().int().positive().optional(),
  bollingerPeriod: z.number().int().positive().optional(),
  bollingerStdDev: z.number().positive().optional(),
  combinedRules: z.array(z.object({
    indicator: z.string(),
    op: z.string(),
    value: z.number(),
  })).optional(),
});

export type RiskConfig = z.infer<typeof RiskConfigSchema>;
export type StrategyParams = z.infer<typeof StrategyParamsSchema>;
