/**
 * Screener AST types shared between frontend and backend.
 *
 * The AST is the intermediate representation between the natural language
 * parser and the compiled screener criteria.
 */

// --- AST nodes ---

export type NlField =
  | "pe_ratio"
  | "pb_ratio"
  | "roe"
  | "roce"
  | "revenue_growth"
  | "eps_growth"
  | "net_margin"
  | "gross_margin"
  | "debt_to_equity"
  | "current_ratio"
  | "dividend_yield"
  | "market_cap"
  | "price"
  | "volume"
  | "rsi"
  | "macd"
  | "sma_cross"
  | "price_above_sma"
  | "volume_spike"
  | "sector"
  | "industry";

export type NlOperator =
  | "above"
  | "below"
  | "between"
  | "crosses_above"
  | "crosses_below"
  | "within";

export type NlBooleanOp = "and" | "or";

export interface NlLiteralNode {
  kind: "literal";
  field: NlField;
  op: NlOperator;
  value: number | string | [number, number];
}

export interface NlCompositeNode {
  kind: "composite";
  op: NlBooleanOp;
  children: NlNode[];
}

export type NlNode = NlLiteralNode | NlCompositeNode;

// --- Compiled filter ---

export interface CompiledFilter {
  field: string;
  op: string;
  value: unknown;
}
