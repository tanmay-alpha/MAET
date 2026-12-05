import { z } from "zod";
import {
  ExchangeSchema,
  ExecutionQuoteSchema,
  MarketDataQualitySchema,
  MarketDataSourceSchema,
} from "../../types/market";

export const PaperAccountStatusSchema = z.enum([
  "ACTIVE",
  "LIQUIDATION_PENDING",
  "LIQUIDATED",
]);
export type PaperAccountStatus = z.infer<typeof PaperAccountStatusSchema>;

const PaperOrderSideSchema = z.enum(["BUY", "SELL"]);
export type PaperOrderSide = z.infer<typeof PaperOrderSideSchema>;

/**
 * STOP_LOSS_MARKET is the protective exit of a bracket: once the stop trades it fills at
 * the triggering price, so a gap through the stop still exits. It is not user-placeable.
 */
const PaperOrderTypeSchema = z.enum([
  "MARKET",
  "LIMIT",
  "STOP_LOSS_LIMIT",
  "STOP_LOSS_MARKET",
]);
export type PaperOrderType = z.infer<typeof PaperOrderTypeSchema>;

const PaperOrderStatusSchema = z.enum([
  "PENDING",
  "TRIGGERED",
  "PARTIALLY_FILLED",
  "FILLED",
  "CANCELLED",
  "REJECTED",
]);
export type PaperOrderStatus = z.infer<typeof PaperOrderStatusSchema>;

export const PaperExecutionReasonSchema = z.enum([
  "USER_ORDER",
  "STOP_TRIGGER",
  "TRAILING_STOP",
  "MARGIN_LIQUIDATION",
]);
export type PaperExecutionReason = z.infer<
  typeof PaperExecutionReasonSchema
>;

const PositiveQuantitySchema = z
  .number()
  .int("Quantity must be a positive whole number")
  .positive("Quantity must be a positive whole number");

const OptionalPositivePriceSchema = z.number().finite().positive().optional();
const IsoDateSchema = z.string().datetime();

export const PaperPositionSchema = z
  .object({
    symbol: z.string().trim().min(1),
    quantity: z.number().finite().refine((value) => value !== 0, {
      message: "Position quantity cannot be zero",
    }),
    averagePrice: z.number().finite().positive(),
    marginLocked: z.number().finite().nonnegative(),
    realisedPnl: z.number().finite(),
    unrealisedPnl: z.number().finite(),
    updatedAt: IsoDateSchema,
  })
  .strict();
export type PaperPosition = z.infer<typeof PaperPositionSchema>;

export const PaperFillSchema = z
  .object({
    id: z.string().min(1),
    orderId: z.string().min(1),
    symbol: z.string().trim().min(1),
    side: PaperOrderSideSchema,
    quantity: PositiveQuantitySchema,
    referencePrice: z.number().finite().positive(),
    fillPrice: z.number().finite().positive(),
    slippage: z.number().finite().nonnegative(),
    fees: z.number().finite().nonnegative(),
    realisedPnl: z.number().finite(),
    quoteSource: MarketDataSourceSchema,
    quoteQuality: MarketDataQualitySchema,
    quoteTimestamp: IsoDateSchema,
    exchange: ExchangeSchema,
    reason: PaperExecutionReasonSchema,
    executedAt: IsoDateSchema,
  })
  .strict();
export type PaperFill = z.infer<typeof PaperFillSchema>;

export const PaperOrderSchema = z
  .object({
    id: z.string().min(1),
    symbol: z.string().trim().min(1),
    side: PaperOrderSideSchema,
    quantity: PositiveQuantitySchema,
    type: PaperOrderTypeSchema,
    status: PaperOrderStatusSchema,
    limitPrice: OptionalPositivePriceSchema,
    stopPrice: OptionalPositivePriceSchema,
    triggeredAt: IsoDateSchema.optional(),
    filledQuantity: z.number().int().nonnegative(),
    averageFillPrice: OptionalPositivePriceSchema,
    stopLossPrice: OptionalPositivePriceSchema,
    takeProfitPrice: OptionalPositivePriceSchema,
    trailingDistance: OptionalPositivePriceSchema,
    trailingHighWatermark: OptionalPositivePriceSchema,
    trailingLowWatermark: OptionalPositivePriceSchema,
    trailingIsPercent: z.boolean().optional(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
    rejectionReason: z.string().optional(),
    parentOrderId: z.string().min(1).optional(),
    quoteSource: MarketDataSourceSchema.optional(),
    quoteQuality: MarketDataQualitySchema.optional(),
    quoteTimestamp: IsoDateSchema.optional(),
    referencePrice: OptionalPositivePriceSchema,
  })
  .strict()
  .superRefine((order, context) => {
    if (order.filledQuantity > order.quantity) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["filledQuantity"],
        message: "Filled quantity cannot exceed order quantity",
      });
    }
    if (
      (order.type === "LIMIT" || order.type === "STOP_LOSS_LIMIT") &&
      order.limitPrice === undefined
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["limitPrice"],
        message: "Limit price is required",
      });
    }
    if ((order.type === "STOP_LOSS_LIMIT" || order.type === "STOP_LOSS_MARKET") && order.stopPrice === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stopPrice"],
        message: "Stop price is required",
      });
    }
  });
export type PaperOrder = z.infer<typeof PaperOrderSchema>;

export const PaperAccountV3Schema = z
  .object({
    version: z.literal(3),
    initialCash: z.number().finite().positive(),
    cash: z.number().finite(),
    allocatedMargin: z.number().finite().nonnegative(),
    maintenanceMargin: z.number().finite().nonnegative(),
    realisedPnl: z.number().finite(),
    status: PaperAccountStatusSchema,
    lockReason: z.string().optional(),
    lockedAt: IsoDateSchema.optional(),
    liquidationCompletedAt: IsoDateSchema.optional(),
    positions: z.array(PaperPositionSchema),
    orders: z.array(PaperOrderSchema),
    fills: z.array(PaperFillSchema),
  })
  .strict();
export type PaperAccount = z.infer<typeof PaperAccountV3Schema>;

const PaperOrderBaseShape = {
  symbol: z.string().trim().min(1, "Select a symbol").transform((value) =>
    value.toUpperCase()
  ),
  side: PaperOrderSideSchema,
  quantity: PositiveQuantitySchema,
};

export const PlacePaperMarketOrderSchema = z
  .object({
    ...PaperOrderBaseShape,
    type: z.literal("MARKET"),
    quote: ExecutionQuoteSchema,
    stopLossPrice: OptionalPositivePriceSchema,
    takeProfitPrice: OptionalPositivePriceSchema,
    trailingDistance: OptionalPositivePriceSchema,
    trailingIsPercent: z.boolean().optional(),
  })
  .strict();

export const PlacePaperLimitOrderSchema = z
  .object({
    ...PaperOrderBaseShape,
    type: z.literal("LIMIT"),
    limitPrice: z.number().finite().positive("Enter a valid limit price"),
    stopLossPrice: OptionalPositivePriceSchema,
    takeProfitPrice: OptionalPositivePriceSchema,
  })
  .strict();

export const PlacePaperStopLimitOrderSchema = z
  .object({
    ...PaperOrderBaseShape,
    type: z.literal("STOP_LOSS_LIMIT"),
    stopPrice: z.number().finite().positive("Enter a valid stop price"),
    limitPrice: z.number().finite().positive("Enter a valid limit price"),
  })
  .strict();

export const PlacePaperOrderSchema = z.discriminatedUnion("type", [
  PlacePaperMarketOrderSchema,
  PlacePaperLimitOrderSchema,
  PlacePaperStopLimitOrderSchema,
]);

export type PlacePaperMarketOrder = z.infer<
  typeof PlacePaperMarketOrderSchema
>;
export type PlacePaperLimitOrder = z.infer<
  typeof PlacePaperLimitOrderSchema
>;
export type PlacePaperStopLimitOrder = z.infer<
  typeof PlacePaperStopLimitOrderSchema
>;
export type PlacePaperOrder = z.infer<typeof PlacePaperOrderSchema>;

export function formatValidationError(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Invalid order input";
  const field = issue.path.join(".");
  return field ? `${field}: ${issue.message}` : issue.message;
}
