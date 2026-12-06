import crypto from "crypto";
import { BigNumber, MedusaError } from "@medusajs/framework/utils";
import type { BigNumberInput } from "@medusajs/framework/types";
import type {
  LiqPayAction,
  LiqPayApiResponse,
  LiqPayApiVersion,
  LiqPayCheckoutParams,
  LiqPayLanguage,
  LiqPayOptions,
  LiqPaySessionData,
} from "./types";

export const LIQPAY_API_URL = "https://www.liqpay.ua/api/request";
export const SUPPORTED_LIQPAY_CURRENCIES = ["UAH", "USD", "EUR"] as const;
const MAX_ORDER_ID_LENGTH = 255;
const MAX_URL_LENGTH = 510;
const MAX_DESCRIPTION_LENGTH = 510;
const REQUEST_TIMEOUT_MS = 15_000;

export function normalizeLiqPayAmount(amount: BigNumberInput): number {
  const numeric = new BigNumber(amount).numeric;
  const rounded = Math.round(numeric * 100) / 100;
  if (!Number.isFinite(rounded) || rounded <= 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Invalid LiqPay payment amount: ${String(amount)}`
    );
  }
  return rounded;
}

export function normalizeLiqPayCurrency(currencyCode: string): string {
  const normalized = (currencyCode || "").trim().toUpperCase();
  if (
    !(SUPPORTED_LIQPAY_CURRENCIES as readonly string[]).includes(normalized)
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Unsupported LiqPay currency "${currencyCode}". Supported currencies: ${SUPPORTED_LIQPAY_CURRENCIES.join(", ")}.`
    );
  }
  return normalized;
}

export function normalizeLiqPayLanguage(
  value: unknown,
  fallback: LiqPayLanguage = "uk"
): LiqPayLanguage {
  if (typeof value !== "string") {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "uk" || normalized === "ua" || normalized.startsWith("uk-")) {
    return "uk";
  }
  if (normalized === "en" || normalized.startsWith("en-")) {
    return "en";
  }
  if (normalized === "ru" || normalized.startsWith("ru-")) {
    return "ru";
  }
  return fallback;
}

export function sanitizeSafeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function buildLiqPayOrderId(sessionId: string, attempt = 1): string {
  const cleanSessionId = sessionId.trim();
  const candidate =
    attempt <= 1 ? cleanSessionId : `${cleanSessionId}__${attempt}`;
  if (candidate.length > MAX_ORDER_ID_LENGTH) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "LiqPay order_id exceeds maximum allowed length (255 characters)."
    );
  }
  return candidate;
}

export function extractSessionIdFromOrderId(orderId: string): string {
  return (orderId || "").split("__")[0].trim();
}

export function resolveConfiguredServerUrl(explicitUrl?: string): string | undefined {
  const direct = sanitizeSafeHttpUrl(explicitUrl);
  if (direct) {
    return direct;
  }

  const baseCandidate =
    process.env.MEDUSA_BACKEND_URL || process.env.RENDER_EXTERNAL_URL;
  if (!baseCandidate) {
    return undefined;
  }

  const trimmedBase = baseCandidate.trim().replace(/\/+$/, "");
  return sanitizeSafeHttpUrl(`${trimmedBase}/hooks/payment/liqpay_liqpay`);
}

export class LiqPayClient {
  private readonly publicKey: string;
  private readonly privateKey: string;
  private readonly sandbox: boolean;
  private readonly action: LiqPayAction;
  private readonly apiVersion: LiqPayApiVersion;
  private readonly serverUrl?: string;
  private readonly resultUrl?: string;
  private readonly defaultLanguage: LiqPayLanguage;
  private readonly descriptionPrefix: string;

  constructor(options: LiqPayOptions = {}) {
    this.publicKey = (options.publicKey ?? "").trim();
    this.privateKey = (options.privateKey ?? "").trim();
    this.sandbox =
      typeof options.sandbox === "boolean"
        ? options.sandbox
        : this.publicKey.startsWith("sandbox_");
    this.action = options.action === "hold" ? "hold" : "pay";
    this.apiVersion = options.apiVersion === 3 ? 3 : 7;
    this.serverUrl = resolveConfiguredServerUrl(options.serverUrl);
    this.resultUrl = sanitizeSafeHttpUrl(options.resultUrl);
    this.defaultLanguage = normalizeLiqPayLanguage(options.defaultLanguage, "uk");
    this.descriptionPrefix =
      options.descriptionPrefix?.trim() || "Order payment";
  }

  get isConfigured(): boolean {
    return Boolean(this.publicKey && this.privateKey);
  }

  get isSandbox(): boolean {
    return this.sandbox;
  }

  private assertConfigured(): void {
    if (!this.isConfigured) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "LiqPay payment provider is not configured. Set LIQPAY_PUBLIC_KEY and LIQPAY_PRIVATE_KEY."
      );
    }
  }

  encodeData(payload: Record<string, unknown>): string {
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  }

  decodeData<T = LiqPayApiResponse>(encodedData: string): T | null {
    if (!encodedData || typeof encodedData !== "string") {
      return null;
    }
    try {
      const json = Buffer.from(encodedData, "base64").toString("utf8");
      return JSON.parse(json) as T;
    } catch {
      return null;
    }
  }

  signData(
    encodedData: string,
    version: LiqPayApiVersion = this.apiVersion
  ): string {
    this.assertConfigured();
    const algorithm = version === 3 ? "sha1" : "sha3-256";
    return crypto
      .createHash(algorithm)
      .update(`${this.privateKey}${encodedData}${this.privateKey}`, "utf8")
      .digest("base64");
  }

  verifySignature(encodedData: string, receivedSignature: string): boolean {
    if (
      !this.isConfigured ||
      typeof encodedData !== "string" ||
      typeof receivedSignature !== "string" ||
      !encodedData.trim() ||
      !receivedSignature.trim()
    ) {
      return false;
    }

    const decoded = this.decodeData<{ version?: unknown }>(encodedData);
    const decodedVersion = Number(decoded?.version);

    // API v7 uses SHA3-256 (44-char base64); API v3 / legacy merchant webhooks use SHA-1 (28-char base64).
    const algorithms: LiqPayApiVersion[] =
      decodedVersion === 3
        ? [3]
        : decodedVersion === 7
        ? [7, 3]
        : [this.apiVersion, this.apiVersion === 7 ? 3 : 7];

    const receivedBuffer = Buffer.from(receivedSignature.trim(), "utf8");

    for (const version of algorithms) {
      const expectedBuffer = Buffer.from(this.signData(encodedData, version), "utf8");
      if (
        expectedBuffer.length === receivedBuffer.length &&
        crypto.timingSafeEqual(expectedBuffer, receivedBuffer)
      ) {
        return true;
      }
    }

    return false;
  }

  buildCheckoutSession(input: {
    sessionId: string;
    amount: BigNumberInput;
    currencyCode: string;
    attempt?: number;
    language?: unknown;
    description?: unknown;
    resultUrl?: unknown;
    serverUrl?: unknown;
  }): LiqPaySessionData {
    this.assertConfigured();

    const attempt =
      typeof input.attempt === "number" && input.attempt >= 1
        ? Math.floor(input.attempt)
        : 1;
    const amount = normalizeLiqPayAmount(input.amount);
    const currency = normalizeLiqPayCurrency(input.currencyCode);
    const orderId = buildLiqPayOrderId(input.sessionId, attempt);
    const language = normalizeLiqPayLanguage(
      input.language,
      this.defaultLanguage
    );

    const rawDescription =
      typeof input.description === "string" && input.description.trim()
        ? input.description.trim()
        : `${this.descriptionPrefix} ${input.sessionId}`;
    const description = rawDescription.slice(0, MAX_DESCRIPTION_LENGTH);

    const resolvedServerUrl =
      sanitizeSafeHttpUrl(input.serverUrl) ?? this.serverUrl;
    const resolvedResultUrl =
      sanitizeSafeHttpUrl(input.resultUrl) ?? this.resultUrl;

    const params: LiqPayCheckoutParams = {
      version: this.apiVersion,
      public_key: this.publicKey,
      action: this.action,
      amount,
      currency,
      description,
      order_id: orderId,
      language,
      ...(this.sandbox ? { sandbox: 1 } : {}),
      ...(resolvedServerUrl ? { server_url: resolvedServerUrl } : {}),
      ...(resolvedResultUrl ? { result_url: resolvedResultUrl } : {}),
    };

    const data = this.encodeData(params as unknown as Record<string, unknown>);
    const signature = this.signData(data, this.apiVersion);

    return {
      id: orderId,
      session_id: input.sessionId,
      order_id: orderId,
      data,
      signature,
      amount,
      currency,
      action: this.action,
      sandbox: this.sandbox,
      language,
      attempt,
      description,
      liqpay_status: "pending",
    };
  }

  async callApi(params: Record<string, unknown>): Promise<LiqPayApiResponse> {
    this.assertConfigured();

    const payload: Record<string, unknown> = {
      version: this.apiVersion,
      public_key: this.publicKey,
      ...params,
    };

    const data = this.encodeData(payload);
    const signature = this.signData(data, this.apiVersion);
    const body = new URLSearchParams({ data, signature });

    const response = await fetch(LIQPAY_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `LiqPay API returned HTTP ${response.status}`
      );
    }

    return (await response.json()) as LiqPayApiResponse;
  }

  async getPaymentStatus(orderId: string): Promise<LiqPayApiResponse> {
    return this.callApi({
      action: "status",
      order_id: orderId,
    });
  }

  async refund(
    orderId: string,
    amount: BigNumberInput
  ): Promise<LiqPayApiResponse> {
    return this.callApi({
      action: "refund",
      order_id: orderId,
      amount: normalizeLiqPayAmount(amount),
    });
  }

  async completeHold(
    orderId: string,
    amount?: BigNumberInput
  ): Promise<LiqPayApiResponse> {
    return this.callApi({
      action: "hold_completion",
      order_id: orderId,
      ...(amount !== undefined ? { amount: normalizeLiqPayAmount(amount) } : {}),
    });
  }
}
