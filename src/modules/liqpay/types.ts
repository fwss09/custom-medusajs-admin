export type LiqPayAction = "pay" | "hold";
export type LiqPayApiVersion = 3 | 7;
export type LiqPayLanguage = "uk" | "en" | "ru";

export interface LiqPayOptions {
  publicKey?: string;
  privateKey?: string;
  sandbox?: boolean;
  action?: LiqPayAction;
  apiVersion?: LiqPayApiVersion;
  serverUrl?: string;
  resultUrl?: string;
  defaultLanguage?: LiqPayLanguage;
  descriptionPrefix?: string;
}

export interface LiqPayCheckoutParams {
  version: LiqPayApiVersion;
  public_key: string;
  action: LiqPayAction;
  amount: number;
  currency: string;
  description: string;
  order_id: string;
  language?: LiqPayLanguage;
  sandbox?: 1;
  server_url?: string;
  result_url?: string;
}

export interface LiqPayApiResponse {
  result?: string;
  status?: string;
  err_code?: string;
  err_description?: string;
  payment_id?: number | string;
  action?: string;
  order_id?: string;
  liqpay_order_id?: string;
  transaction_id?: number | string;
  amount?: number | string;
  currency?: string;
  paytype?: string;
  sender_card_mask2?: string;
  create_date?: number;
  end_date?: number;
  version?: number;
  [key: string]: unknown;
}

export interface LiqPaySessionData {
  id: string;
  session_id: string;
  order_id: string;
  data: string;
  signature: string;
  amount: number;
  currency: string;
  action: LiqPayAction;
  sandbox: boolean;
  language: LiqPayLanguage;
  attempt: number;
  description: string;
  liqpay_status?: string;
  payment_id?: number | string;
  transaction_id?: number | string;
  paytype?: string;
  err_code?: string;
  err_description?: string;
  verified_at?: string;
  last_refund?: Record<string, unknown>;
  [key: string]: unknown;
}
