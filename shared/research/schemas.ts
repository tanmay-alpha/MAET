import { z } from "zod";

export const IndicatorInstanceSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["SMA", "EMA", "BOLLINGER_BANDS", "VWAP", "SUPERTREND", "VOLUME", "RSI", "MACD", "ATR", "OBV"]),
  pane: z.enum(["main", "subpanel"]).default("main"),
  parameters: z.record(z.any()).default({}),
  style: z.object({ color: z.string(), lineWidth: z.number().optional() }).default({ color: "#3b82f6" }),
  visible: z.boolean().default(true),
});
export type IndicatorInstance = z.infer<typeof IndicatorInstanceSchema>;
