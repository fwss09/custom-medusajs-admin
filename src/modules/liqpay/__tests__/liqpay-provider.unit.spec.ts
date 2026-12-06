import crypto from "crypto";
import { PaymentActions, PaymentSessionStatus } from "@medusajs/framework/utils";
import LiqPayProviderService from "../service";
import { LiqPayClient } from "../client";

const TEST_PUBLIC_KEY = "sandbox_i00000000";
const TEST_PRIVATE_KEY = "sandbox_secret_key_for_tests";

function signWithAlgo(
  privateKey: string,
  data: string,
  algo: "sha3-256" | "sha1"
): string {
  return crypto
    .createHash(algo)
    .update(`${privateKey}${data}${privateKey}`, "utf8")
    .digest("base64");
}

describe("LiqPayClient & LiqPayProviderService", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("signs v7 with SHA3-256 and v3 with SHA-1 and rejects tampered signatures", () => {
    const v7Client = new LiqPayClient({
      publicKey: TEST_PUBLIC_KEY,
      privateKey: TEST_PRIVATE_KEY,
      apiVersion: 7,
    });
    const session = v7Client.buildCheckoutSession({
      sessionId: "payses_test_1",
      amount: 1250.5,
      currencyCode: "uah",
      language: "uk",
    });

    expect(session.sandbox).toBe(true);
    expect(session.currency).toBe("UAH");
    expect(session.amount).toBe(1250.5);
    expect(session.signature).toBe(
      signWithAlgo(TEST_PRIVATE_KEY, session.data, "sha3-256")
    );
    expect(v7Client.verifySignature(session.data, session.signature)).toBe(true);
    expect(v7Client.verifySignature(session.data, "invalid_sig")).toBe(false);

    const decoded = JSON.parse(
      Buffer.from(session.data, "base64").toString("utf8")
    );
    expect(decoded.version).toBe(7);
    expect(decoded.sandbox).toBe(1);
    expect(decoded.private_key).toBeUndefined();

    const v3Client = new LiqPayClient({
      publicKey: TEST_PUBLIC_KEY,
      privateKey: TEST_PRIVATE_KEY,
      apiVersion: 3,
    });
    const v3Session = v3Client.buildCheckoutSession({
      sessionId: "payses_test_2",
      amount: 500,
      currencyCode: "uah",
    });
    expect(v3Session.signature).toBe(
      signWithAlgo(TEST_PRIVATE_KEY, v3Session.data, "sha1")
    );
    expect(v3Client.verifySignature(v3Session.data, v3Session.signature)).toBe(
      true
    );
  });

  it("initiates and updates payment sessions without exposing private key", async () => {
    const service = new LiqPayProviderService(
      {},
      {
        publicKey: TEST_PUBLIC_KEY,
        privateKey: TEST_PRIVATE_KEY,
      }
    );

    const init = await service.initiatePayment({
      amount: 499,
      currency_code: "uah",
      data: {
        session_id: "payses_abc",
        language: "uk",
        result_url: "https://shop.example.com/checkout?liqpay_return=1",
      },
      context: { idempotency_key: "payses_abc" },
    });

    expect(init.id).toBe("payses_abc");
    expect(init.status).toBe(PaymentSessionStatus.PENDING);
    expect(JSON.stringify(init.data)).not.toContain(TEST_PRIVATE_KEY);

    const unchanged = await service.updatePayment({
      amount: 499,
      currency_code: "uah",
      data: init.data,
    });
    expect(unchanged.data?.data).toBe(init.data?.data);

    const retried = await service.updatePayment({
      amount: 599,
      currency_code: "uah",
      data: { ...init.data, retry: true },
    });
    expect(retried.data?.order_id).toBe("payses_abc__2");
    expect(retried.data?.amount).toBe(599);
  });

  it("authorizes via LiqPay status API and rejects tampered amounts", async () => {
    const service = new LiqPayProviderService(
      {},
      {
        publicKey: TEST_PUBLIC_KEY,
        privateKey: TEST_PRIVATE_KEY,
      }
    );

    const init = await service.initiatePayment({
      amount: 1000,
      currency_code: "uah",
      data: { session_id: "payses_auth_1" },
    });

    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        result: "ok",
        status: "sandbox",
        action: "pay",
        order_id: "payses_auth_1",
        payment_id: 987654,
        amount: 1000,
        currency: "UAH",
        paytype: "card",
      }),
    }) as typeof fetch;

    const okAuth = await service.authorizePayment({ data: init.data });
    expect(okAuth.status).toBe(PaymentSessionStatus.CAPTURED);
    expect(okAuth.data?.payment_id).toBe(987654);

    // Amount mismatch must fail authorization
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        result: "ok",
        status: "sandbox",
        action: "pay",
        order_id: "payses_auth_1",
        payment_id: 987654,
        amount: 1,
        currency: "UAH",
      }),
    }) as typeof fetch;

    const tamperedAuth = await service.authorizePayment({ data: init.data });
    expect(tamperedAuth.status).toBe(PaymentSessionStatus.ERROR);
  });

  it("verifies urlencoded and JSON webhooks and maps LiqPay statuses accurately", async () => {
    const service = new LiqPayProviderService(
      {},
      {
        publicKey: TEST_PUBLIC_KEY,
        privateKey: TEST_PRIVATE_KEY,
      }
    );

    const payloadJson = {
      version: 7,
      status: "sandbox",
      action: "pay",
      order_id: "payses_hook_1__2",
      amount: 350,
      currency: "UAH",
      payment_id: 112233,
    };
    const encodedData = Buffer.from(JSON.stringify(payloadJson), "utf8").toString(
      "base64"
    );
    const validSig = signWithAlgo(TEST_PRIVATE_KEY, encodedData, "sha3-256");

    const parsedBodyHook = await service.getWebhookActionAndData({
      data: { data: encodedData, signature: validSig },
      rawData: "",
      headers: {},
    });
    expect(parsedBodyHook.action).toBe(PaymentActions.SUCCESSFUL);
    expect(parsedBodyHook.data?.session_id).toBe("payses_hook_1");

    const rawUrlEncodedHook = await service.getWebhookActionAndData({
      data: {},
      rawData: Buffer.from(
        new URLSearchParams({ data: encodedData, signature: validSig }).toString(),
        "utf8"
      ),
      headers: {},
    });
    expect(rawUrlEncodedHook.action).toBe(PaymentActions.SUCCESSFUL);
    expect(rawUrlEncodedHook.data?.session_id).toBe("payses_hook_1");

    const rejectedHook = await service.getWebhookActionAndData({
      data: { data: encodedData, signature: "forged" },
      rawData: "",
      headers: {},
    });
    expect(rejectedHook.action).toBe(PaymentActions.NOT_SUPPORTED);
  });
});
