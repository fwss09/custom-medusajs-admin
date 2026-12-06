import {
  AbstractPaymentProvider,
  BigNumber,
  MedusaError,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils";
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  Logger,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types";
import {
  extractSessionIdFromOrderId,
  LiqPayClient,
  normalizeLiqPayAmount,
  normalizeLiqPayCurrency,
  normalizeLiqPayLanguage,
} from "./client";
import type {
  LiqPayApiResponse,
  LiqPayOptions,
  LiqPaySessionData,
} from "./types";

type InjectedDependencies = {
  logger?: Logger;
};

const TRANSIENT_LIQPAY_STATUSES = new Set([
  "processing",
  "wait_secure",
  "3ds_verify",
  "otp_verify",
]);

const PENDING_LIQPAY_STATUSES = new Set([
  "wait_accept",
  "wait_secure",
  "wait_qr",
  "wait_sender",
  "wait_card",
  "wait_compensation",
  "invoice_wait",
  "processing",
  "prepared",
  "3ds_verify",
  "otp_verify",
  "cvv_verify",
  "pin_verify",
  "phone_verify",
  "captcha_verify",
  "password_verify",
  "cash_wait",
]);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractWebhookCredentials(
  payload: ProviderWebhookPayload["payload"]
): { data?: string; signature?: string } {
  const body = (payload?.data ?? {}) as Record<string, unknown>;
  if (typeof body.data === "string" && typeof body.signature === "string") {
    return { data: body.data, signature: body.signature };
  }

  const raw = payload?.rawData;
  const rawString = Buffer.isBuffer(raw)
    ? raw.toString("utf8")
    : typeof raw === "string"
    ? raw
    : "";

  if (!rawString) {
    return {};
  }

  if (rawString.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(rawString) as Record<string, unknown>;
      if (
        typeof parsed.data === "string" &&
        typeof parsed.signature === "string"
      ) {
        return { data: parsed.data, signature: parsed.signature };
      }
    } catch {
      return {};
    }
  }

  const params = new URLSearchParams(rawString);
  const data = params.get("data") ?? undefined;
  const signature = params.get("signature") ?? undefined;
  return { data, signature };
}

function amountsMatch(expected: unknown, actual: unknown): boolean {
  if (expected === undefined || expected === null) {
    return true;
  }
  const expectedNum = Number(expected);
  const actualNum = Number(actual);
  if (!Number.isFinite(expectedNum) || !Number.isFinite(actualNum)) {
    return false;
  }
  return Math.abs(expectedNum - actualNum) < 0.01;
}

function currenciesMatch(expected: unknown, actual: unknown): boolean {
  if (typeof expected !== "string" || !expected.trim()) {
    return true;
  }
  if (typeof actual !== "string" || !actual.trim()) {
    return false;
  }
  return expected.trim().toUpperCase() === actual.trim().toUpperCase();
}

export class LiqPayProviderService extends AbstractPaymentProvider<LiqPayOptions> {
  static identifier = "liqpay";

  protected readonly logger_?: Logger;
  protected readonly options_: LiqPayOptions;
  protected readonly client_: LiqPayClient;

  static validateOptions(options: Record<string, unknown>) {
    const publicKey =
      typeof options.publicKey === "string" ? options.publicKey.trim() : "";
    const privateKey =
      typeof options.privateKey === "string" ? options.privateKey.trim() : "";

    if ((publicKey && !privateKey) || (!publicKey && privateKey)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "LiqPay requires both `publicKey` and `privateKey` options."
      );
    }

    if (
      options.apiVersion !== undefined &&
      options.apiVersion !== 3 &&
      options.apiVersion !== 7
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "LiqPay `apiVersion` option must be 3 or 7."
      );
    }

    if (
      options.action !== undefined &&
      options.action !== "pay" &&
      options.action !== "hold"
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "LiqPay `action` option must be 'pay' or 'hold'."
      );
    }
  }

  constructor(container: InjectedDependencies, options: LiqPayOptions = {}) {
    super(container, options);
    this.logger_ = container?.logger;
    this.options_ = options;
    this.client_ = new LiqPayClient(options);

    if (!this.client_.isConfigured) {
      this.logger_?.warn(
        "[LiqPay] LIQPAY_PUBLIC_KEY or LIQPAY_PRIVATE_KEY is missing. LiqPay checkout will reject payment initiation until configured."
      );
    }
  }

  private getOrderIdFromData(data?: Record<string, unknown>): string | undefined {
    const orderId = (data?.order_id as string) || (data?.id as string);
    return typeof orderId === "string" && orderId.trim() ? orderId.trim() : undefined;
  }

  private mapLiqPayStatus(
    liqpayResponse: LiqPayApiResponse,
    existingData?: Record<string, unknown>
  ): GetPaymentStatusOutput {
    const status = String(liqpayResponse.status || "").toLowerCase();
    const errCode = String(liqpayResponse.err_code || "").toLowerCase();
    const effectiveAction = String(
      liqpayResponse.action || existingData?.action || "pay"
    ).toLowerCase();

    const mergedData: Record<string, unknown> = {
      ...(existingData ?? {}),
      liqpay_status: status || existingData?.liqpay_status,
      ...(liqpayResponse.payment_id !== undefined
        ? { payment_id: liqpayResponse.payment_id }
        : {}),
      ...(liqpayResponse.transaction_id !== undefined
        ? { transaction_id: liqpayResponse.transaction_id }
        : {}),
      ...(liqpayResponse.paytype ? { paytype: liqpayResponse.paytype } : {}),
      ...(liqpayResponse.err_code ? { err_code: liqpayResponse.err_code } : {}),
      ...(liqpayResponse.err_description
        ? { err_description: liqpayResponse.err_description }
        : {}),
      verified_at: new Date().toISOString(),
    };

    if (status === "success" || status === "sandbox") {
      if (
        !amountsMatch(existingData?.amount, liqpayResponse.amount) ||
        !currenciesMatch(existingData?.currency, liqpayResponse.currency)
      ) {
        this.logger_?.error(
          `[LiqPay] Amount/currency mismatch for order ${String(
            existingData?.order_id
          )}: expected ${String(existingData?.amount)} ${String(
            existingData?.currency
          )}, got ${String(liqpayResponse.amount)} ${String(
            liqpayResponse.currency
          )}`
        );
        return {
          status: PaymentSessionStatus.ERROR,
          data: {
            ...mergedData,
            err_code: "amount_or_currency_mismatch",
            err_description: "Verified LiqPay payment details do not match session total.",
          },
        };
      }

      return {
        status:
          effectiveAction === "hold"
            ? PaymentSessionStatus.AUTHORIZED
            : PaymentSessionStatus.CAPTURED,
        data: mergedData,
      };
    }

    if (status === "hold_wait") {
      if (
        !amountsMatch(existingData?.amount, liqpayResponse.amount) ||
        !currenciesMatch(existingData?.currency, liqpayResponse.currency)
      ) {
        return {
          status: PaymentSessionStatus.ERROR,
          data: {
            ...mergedData,
            err_code: "amount_or_currency_mismatch",
            err_description: "Verified LiqPay hold details do not match session total.",
          },
        };
      }
      return {
        status: PaymentSessionStatus.AUTHORIZED,
        data: mergedData,
      };
    }

    if (status === "reversed") {
      return { status: PaymentSessionStatus.CANCELED, data: mergedData };
    }

    if (status === "error" && errCode === "payment_not_found") {
      return {
        status: PaymentSessionStatus.PENDING,
        data: {
          ...(existingData ?? {}),
          liqpay_status: "pending",
        },
      };
    }

    if (status === "failure" || status === "error") {
      return { status: PaymentSessionStatus.ERROR, data: mergedData };
    }

    if (PENDING_LIQPAY_STATUSES.has(status)) {
      return { status: PaymentSessionStatus.PENDING, data: mergedData };
    }

    return { status: PaymentSessionStatus.PENDING, data: mergedData };
  }

  async initiatePayment(
    input: InitiatePaymentInput
  ): Promise<InitiatePaymentOutput> {
    const sessionId =
      (input.data?.session_id as string | undefined)?.trim() ||
      input.context?.idempotency_key?.trim();

    if (!sessionId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Missing payment session_id when initiating LiqPay payment."
      );
    }

    const attempt =
      typeof input.data?.attempt === "number" && input.data.attempt >= 1
        ? input.data.attempt
        : 1;

    const sessionData = this.client_.buildCheckoutSession({
      sessionId,
      amount: input.amount,
      currencyCode: input.currency_code,
      attempt,
      language: input.data?.language,
      description: input.data?.description,
      resultUrl: input.data?.result_url,
      serverUrl: input.data?.server_url,
    });

    return {
      id: sessionData.order_id,
      status: PaymentSessionStatus.PENDING,
      data: sessionData,
    };
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const existing = (input.data ?? {}) as Partial<LiqPaySessionData>;
    const sessionId =
      existing.session_id ||
      input.context?.idempotency_key ||
      (existing.order_id
        ? extractSessionIdFromOrderId(existing.order_id)
        : "");

    if (!sessionId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Missing session_id when updating LiqPay payment session."
      );
    }

    const normalizedAmount = normalizeLiqPayAmount(input.amount);
    const normalizedCurrency = normalizeLiqPayCurrency(input.currency_code);
    const requestedLanguage = normalizeLiqPayLanguage(
      input.data?.language ?? existing.language,
      this.options_.defaultLanguage ?? "uk"
    );
    const forceRetry = Boolean(input.data?.retry);

    if (
      !forceRetry &&
      existing.data &&
      existing.signature &&
      existing.amount === normalizedAmount &&
      existing.currency === normalizedCurrency &&
      existing.language === requestedLanguage
    ) {
      return {
        status: PaymentSessionStatus.PENDING,
        data: existing as Record<string, unknown>,
      };
    }

    const nextAttempt = forceRetry ? (existing.attempt ?? 1) + 1 : existing.attempt ?? 1;

    const sessionData = this.client_.buildCheckoutSession({
      sessionId,
      amount: normalizedAmount,
      currencyCode: normalizedCurrency,
      attempt: nextAttempt,
      language: requestedLanguage,
      description: input.data?.description ?? existing.description,
      resultUrl: input.data?.result_url,
      serverUrl: input.data?.server_url,
    });

    return {
      status: PaymentSessionStatus.PENDING,
      data: sessionData,
    };
  }

  async getPaymentStatus(
    input: GetPaymentStatusInput
  ): Promise<GetPaymentStatusOutput> {
    const orderId = this.getOrderIdFromData(input.data);
    if (!orderId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Missing LiqPay order_id while checking payment status."
      );
    }

    const liqpayResponse = await this.client_.getPaymentStatus(orderId);
    return this.mapLiqPayStatus(liqpayResponse, input.data);
  }

  async authorizePayment(
    input: AuthorizePaymentInput
  ): Promise<AuthorizePaymentOutput> {
    const orderId = this.getOrderIdFromData(input.data);
    if (!orderId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Missing LiqPay order_id while authorizing payment."
      );
    }

    // Retry briefly only if LiqPay still reports an in-flight transient processing status
    // right after client widget callback returns.
    let result = await this.getPaymentStatus({ data: input.data });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const liqpayStatus = String(
        result.data?.liqpay_status || ""
      ).toLowerCase();
      if (
        result.status === PaymentSessionStatus.CAPTURED ||
        result.status === PaymentSessionStatus.AUTHORIZED ||
        !TRANSIENT_LIQPAY_STATUSES.has(liqpayStatus)
      ) {
        break;
      }
      await delay(400);
      result = await this.getPaymentStatus({ data: input.data });
    }

    return result;
  }

  async capturePayment(
    input: CapturePaymentInput
  ): Promise<CapturePaymentOutput> {
    const orderId = this.getOrderIdFromData(input.data);
    if (!orderId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Missing LiqPay order_id while capturing payment."
      );
    }

    const currentStatus = String(
      input.data?.liqpay_status || ""
    ).toLowerCase();
    if (currentStatus === "success" || currentStatus === "sandbox") {
      return { data: input.data };
    }

    const liveStatus = await this.client_.getPaymentStatus(orderId);
    const liveStatusName = String(liveStatus.status || "").toLowerCase();

    if (liveStatusName === "success" || liveStatusName === "sandbox") {
      return {
        data: {
          ...(input.data ?? {}),
          liqpay_status: liveStatusName,
          payment_id: liveStatus.payment_id ?? input.data?.payment_id,
          transaction_id: liveStatus.transaction_id ?? input.data?.transaction_id,
          verified_at: new Date().toISOString(),
        },
      };
    }

    if (liveStatusName === "hold_wait" || currentStatus === "hold_wait") {
      const completionResponse = await this.client_.completeHold(
        orderId,
        input.data?.amount as number | undefined
      );
      const completionStatus = String(
        completionResponse.status || ""
      ).toLowerCase();

      if (
        completionResponse.result === "error" ||
        completionStatus === "error" ||
        completionStatus === "failure"
      ) {
        throw new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          completionResponse.err_description ||
            "LiqPay hold completion failed."
        );
      }

      return {
        data: {
          ...(input.data ?? {}),
          liqpay_status: completionStatus || "success",
          payment_id: completionResponse.payment_id ?? input.data?.payment_id,
          verified_at: new Date().toISOString(),
        },
      };
    }

    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      `LiqPay payment cannot be captured from status "${liveStatusName || "unknown"}".`
    );
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const orderId = this.getOrderIdFromData(input.data);
    if (!orderId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Missing LiqPay order_id while refunding payment."
      );
    }

    const refundAmount = normalizeLiqPayAmount(input.amount);
    const response = await this.client_.refund(orderId, refundAmount);
    const status = String(response.status || "").toLowerCase();

    if (response.result === "error" || status === "error" || status === "failure") {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        response.err_description || "LiqPay refund failed."
      );
    }

    return {
      data: {
        ...(input.data ?? {}),
        liqpay_status: status || input.data?.liqpay_status,
        last_refund: {
          amount: refundAmount,
          status: response.status,
          payment_id: response.payment_id,
          refunded_at: new Date().toISOString(),
        },
      },
    };
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const orderId = this.getOrderIdFromData(input.data);
    if (!orderId) {
      return { data: input.data };
    }

    try {
      const liveStatus = await this.client_.getPaymentStatus(orderId);
      const status = String(liveStatus.status || "").toLowerCase();

      if (status === "hold_wait" && liveStatus.amount) {
        await this.client_.refund(orderId, Number(liveStatus.amount));
        return {
          data: {
            ...(input.data ?? {}),
            liqpay_status: "reversed",
          },
        };
      }
    } catch (error) {
      this.logger_?.warn(
        `[LiqPay] Unable to inspect payment during cancelPayment for ${orderId}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }

    return { data: input.data };
  }

  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    return { data: input.data };
  }

  async retrievePayment(
    input: RetrievePaymentInput
  ): Promise<RetrievePaymentOutput> {
    const orderId = this.getOrderIdFromData(input.data);
    if (!orderId) {
      return { data: input.data };
    }

    try {
      const statusResult = await this.getPaymentStatus({ data: input.data });
      return { data: statusResult.data };
    } catch {
      return { data: input.data };
    }
  }

  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    const { data: encodedData, signature } = extractWebhookCredentials(payload);

    if (!encodedData || !signature) {
      this.logger_?.warn(
        "[LiqPay] Received webhook missing `data` or `signature`."
      );
      return { action: PaymentActions.NOT_SUPPORTED };
    }

    if (!this.client_.verifySignature(encodedData, signature)) {
      this.logger_?.warn("[LiqPay] Rejected webhook with invalid signature.");
      return { action: PaymentActions.NOT_SUPPORTED };
    }

    const decoded = this.client_.decodeData<LiqPayApiResponse>(encodedData);
    if (!decoded || typeof decoded.order_id !== "string") {
      this.logger_?.warn("[LiqPay] Rejected webhook with malformed payload.");
      return { action: PaymentActions.NOT_SUPPORTED };
    }

    const sessionId = extractSessionIdFromOrderId(decoded.order_id);
    if (!sessionId) {
      return { action: PaymentActions.NOT_SUPPORTED };
    }

    const amount = new BigNumber(Number(decoded.amount ?? 0));
    const status = String(decoded.status || "").toLowerCase();
    const actionType = String(decoded.action || "pay").toLowerCase();

    if (status === "success" || status === "sandbox") {
      return {
        action:
          actionType === "hold"
            ? PaymentActions.AUTHORIZED
            : PaymentActions.SUCCESSFUL,
        data: { session_id: sessionId, amount },
      };
    }

    if (status === "hold_wait") {
      return {
        action: PaymentActions.AUTHORIZED,
        data: { session_id: sessionId, amount },
      };
    }

    if (status === "reversed") {
      return {
        action: PaymentActions.CANCELED,
        data: { session_id: sessionId, amount },
      };
    }

    if (status === "failure" || status === "error") {
      return {
        action: PaymentActions.FAILED,
        data: { session_id: sessionId, amount },
      };
    }

    if (PENDING_LIQPAY_STATUSES.has(status)) {
      return {
        action: PaymentActions.PENDING,
        data: { session_id: sessionId, amount },
      };
    }

    return { action: PaymentActions.NOT_SUPPORTED };
  }
}

export default LiqPayProviderService;
