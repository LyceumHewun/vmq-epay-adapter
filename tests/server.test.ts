import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Config } from "../src/config";
import { OrderStore } from "../src/db";
import { paymentPage } from "../src/html";
import { createApp, deliverDueNotifications } from "../src/server";
import { signEpay, signVmqCallback, signVmqGetState } from "../src/signature";
import { VmqClient } from "../src/vmq";

const config: Config = {
  epayPid: "1000",
  epayKey: "epay-secret",
  vmqBaseUrl: "http://vmq.local",
  vmqKey: "vmq-secret",
  vmqTimeoutMinutes: 5,
  adapterBaseUrl: "http://adapter.local",
  enabledPayTypes: ["alipay", "wxpay"],
  port: 3000,
  dbPath: ":memory:",
};

let store: OrderStore;
let app: (request: Request) => Promise<Response>;
let notifyHits: URL[];
let vmqCreateInputs: Array<{ payId: string; type: number; price: string; timeOut: number }>;

beforeEach(() => {
  store = new OrderStore(":memory:");
  notifyHits = [];
  vmqCreateInputs = [];
  const vmqClient = {
    async createOrder(input: { payId: string; type: number; price: string; timeOut: number }) {
      vmqCreateInputs.push(input);
      return {
        payId: input.payId,
        orderId: `VMQ-${input.payId}`,
        payType: input.type,
        price: input.price,
        reallyPrice: input.payId === "O-1" ? "10.01" : input.price,
        payUrl: `PAYURL-${input.payId}`,
        isAuto: 1,
        state: 0,
        timeOut: 5,
        date: Date.now(),
      };
    },
    qrcodeUrl(payUrl: string) {
      return `http://vmq.local/enQrcode?url=${encodeURIComponent(payUrl)}`;
    },
    async getState() {
      return new Response(JSON.stringify({ code: 1, msg: "成功", data: { state: 1 } }), {
        headers: { "content-type": "application/json" },
      });
    },
  } as VmqClient;
  app = createApp({ config, store, vmqClient });
});

afterEach(() => {
  store.close();
});

test("mapi creates vmq order and returns epay-compatible payload", async () => {
  const params = signedOrderParams();
  const res = await app(formRequest("http://adapter.local/mapi.php", params));
  expect(res.status).toBe(200);
  const body = await readJson<Record<string, string | number>>(res);
  expect(body.code).toBe(1);
  expect(body.trade_no).toBe("VMQ-O-1");
  expect(body.qrcode).toBe("http://adapter.local/qr/VMQ-O-1");
  expect(body.payurl).toBe("http://adapter.local/pay/VMQ-O-1");
  expect(vmqCreateInputs[0].timeOut).toBe(5);
});

test("submit without type returns chooser page after signature validation", async () => {
  const params = signedOrderParams({ type: undefined });
  const res = await app(formRequest("http://adapter.local/submit.php", params));
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain("选择支付方式");
  expect(html).toContain("selected_type");
});

test("enabled pay types limit chooser and order creation", async () => {
  const alipayOnlyConfig: Config = { ...config, enabledPayTypes: ["alipay"] };
  const alipayOnlyApp = createApp({ config: alipayOnlyConfig, store, vmqClient: fakeVmqClient() });

  const chooser = await alipayOnlyApp(formRequest("http://adapter.local/submit.php", signedOrderParams({ type: undefined })));
  const html = await chooser.text();
  expect(html).toContain("支付宝");
  expect(html).not.toContain("微信支付");

  const wx = await alipayOnlyApp(formRequest("http://adapter.local/mapi.php", signedOrderParams({ type: "wxpay" })));
  expect(await readJson<Record<string, string | number>>(wx)).toEqual({ code: -1, msg: "pay type disabled: wxpay" });

  const submitWx = await alipayOnlyApp(formRequest("http://adapter.local/submit.php", signedOrderParams({ type: "wxpay" })));
  const submitWxHtml = await submitWx.text();
  expect(submitWx.status).toBe(400);
  expect(submitWxHtml).toContain("data-unsupported-dialog");
  expect(submitWxHtml).toContain("不支持这个支付方式");
  expect(submitWxHtml).toContain("当前可用：支付宝");
  expect(submitWxHtml).not.toContain("/qr/");

  const query = await alipayOnlyApp(new Request("http://adapter.local/api.php?act=query&pid=1000&key=epay-secret"));
  expect((await readJson<Record<string, string | number>>(query)).pay_type).toBe("alipay");
});

test("wxpay-only config rejects alipay", async () => {
  const wxpayOnlyConfig: Config = { ...config, enabledPayTypes: ["wxpay"] };
  const wxpayOnlyApp = createApp({ config: wxpayOnlyConfig, store, vmqClient: fakeVmqClient() });

  const alipayMapi = await wxpayOnlyApp(formRequest("http://adapter.local/mapi.php", signedOrderParams({ type: "alipay" })));
  expect(await readJson<Record<string, string | number>>(alipayMapi)).toEqual({ code: -1, msg: "pay type disabled: alipay" });

  const alipaySubmit = await wxpayOnlyApp(formRequest("http://adapter.local/submit.php", signedOrderParams({ type: "alipay" })));
  const html = await alipaySubmit.text();
  expect(alipaySubmit.status).toBe(400);
  expect(html).toContain("不支持这个支付方式");
  expect(html).toContain("当前可用：微信");
  expect(html).not.toContain("/qr/");

  const health = await wxpayOnlyApp(new Request("http://adapter.local/health"));
  expect((await readJson<Record<string, string | number>>(health)).pay_type).toBe("wxpay");
});

test("missing enabled pay types defaults to both channels", async () => {
  const legacyConfig = { ...config };
  delete (legacyConfig as Partial<Config>).enabledPayTypes;
  const legacyApp = createApp({ config: legacyConfig as Config, store, vmqClient: fakeVmqClient() });

  const res = await legacyApp(formRequest("http://adapter.local/mapi.php", signedOrderParams({ type: "wxpay" })));
  const body = await readJson<Record<string, string | number>>(res);
  expect(body.code).toBe(1);
  expect(body.trade_no).toBe("VMQ-O-1");
});

test("submit chooser selection creates order with original signature", async () => {
  const params = signedOrderParams({ type: undefined });
  params.selected_type = "wxpay";
  const res = await app(formRequest("http://adapter.local/submit.php", params));
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("http://adapter.local/pay/VMQ-O-1");
  expect(store.findByOutTradeNo("O-1")?.type).toBe("wxpay");
});

test("duplicate out_trade_no reuses matching order and rejects conflicts", async () => {
  const first = await app(formRequest("http://adapter.local/mapi.php", signedOrderParams()));
  expect((await readJson<Record<string, string | number>>(first)).code).toBe(1);

  const second = await app(formRequest("http://adapter.local/mapi.php", signedOrderParams()));
  expect((await readJson<Record<string, string | number>>(second)).trade_no).toBe("VMQ-O-1");

  const conflict = await app(formRequest("http://adapter.local/mapi.php", signedOrderParams({ money: "11.00" })));
  expect(await readJson<Record<string, string | number>>(conflict)).toEqual({ code: -1, msg: "duplicate out_trade_no conflict" });
});

test("vmq notify marks paid and retries merchant notify", async () => {
  await app(formRequest("http://adapter.local/mapi.php", signedOrderParams()));

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    notifyHits.push(new URL(String(input)));
    return new Response("success");
  }) as typeof fetch;
  try {
    const params = {
      payId: "O-1",
      param: "sku-1",
      type: "2",
      price: "10.00",
      reallyPrice: "10.01",
    };
    const notifyUrl = new URL("http://adapter.local/vmq/notify");
    for (const [key, value] of Object.entries(params)) notifyUrl.searchParams.set(key, value);
    notifyUrl.searchParams.set("sign", signVmqCallback(params.payId, params.param, params.type, params.price, params.reallyPrice, config.vmqKey));

    const res = await app(new Request(notifyUrl.toString()));
    expect(await res.text()).toBe("success");
    await deliverDueNotifications({ config, store, vmqClient: {} as VmqClient });

    const order = store.findByOutTradeNo("O-1");
    expect(order?.state).toBe("paid");
    expect(notifyHits).toHaveLength(1);
    expect(notifyHits[0].searchParams.get("trade_status")).toBe("TRADE_SUCCESS");
    expect(notifyHits[0].searchParams.get("out_trade_no")).toBe("O-1");
    expect(notifyHits[0].searchParams.get("sign_type")).toBe("MD5");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("payment page warns exact amount and pay status updates after vmq notify", async () => {
  await app(formRequest("http://adapter.local/mapi.php", signedOrderParams()));

  const page = await app(new Request("http://adapter.local/pay/VMQ-O-1"));
  const html = await page.text();
  expect(html).toContain("实付金额");
  expect(html).toContain("¥10.01");
  expect(html).toContain("订单金额 ¥10.00");
  expect(html).toContain("请务必按实付金额 ¥10.01 付款");
  expect(html).toContain("data-countdown");
  expect(html).toContain("剩余支付时间");
  expect(html).not.toContain("data-amount-dialog");
  expect(html).not.toContain("付款金额提醒");
  expect(html).toContain("/pay-status/VMQ-O-1");
  expect(html).toContain("/qr/VMQ-O-1");
  expect(html).not.toContain("vmq.local");
  expect(html).not.toContain("PAYURL-O-1");

  const pending = await app(new Request("http://adapter.local/pay-status/VMQ-O-1"));
  expect((await readJson<Record<string, string | number>>(pending)).state).toBe("pending");

  const params = {
    payId: "O-1",
    param: "sku-1",
    type: "2",
    price: "10.00",
    reallyPrice: "10.01",
  };
  const notifyUrl = new URL("http://adapter.local/vmq/notify");
  for (const [key, value] of Object.entries(params)) notifyUrl.searchParams.set(key, value);
  notifyUrl.searchParams.set("sign", signVmqCallback(params.payId, params.param, params.type, params.price, params.reallyPrice, config.vmqKey));
  await app(new Request(notifyUrl.toString()));

  const paid = await app(new Request("http://adapter.local/pay-status/VMQ-O-1"));
  expect((await readJson<Record<string, string | number>>(paid)).state).toBe("paid");
});

test("payment page shows expired state with blurred qrcode after timeout", async () => {
  await app(formRequest("http://adapter.local/mapi.php", signedOrderParams()));
  const order = store.findByOutTradeNo("O-1");
  if (!order) throw new Error("order not found");

  const html = paymentPage(
    { ...order, created_at: Date.now() - 6 * 60_000, vmq_time_out: 5 },
    "/qr/VMQ-O-1",
    "http://merchant.local/return",
  );

  expect(html).toContain("订单已过期");
  expect(html).toContain('class="qr-box expired"');
  expect(html).toContain('class="countdown expired"');
  expect(html).not.toContain("请务必按实付金额");
});

test("qr route proxies vmq qrcode without exposing vmq url to page", async () => {
  await app(formRequest("http://adapter.local/mapi.php", signedOrderParams()));

  const originalFetch = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    seen.push(String(input));
    return new Response("png-bytes", { headers: { "content-type": "image/png" } });
  }) as typeof fetch;
  try {
    const res = await app(new Request("http://adapter.local/qr/VMQ-O-1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(await res.text()).toBe("png-bytes");
    expect(seen[0]).toContain("http://vmq.local/enQrcode");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("status proxies vmq getState and normalizes response shape", async () => {
  const originalFetch = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    seen.push(String(input));
    return new Response(JSON.stringify({
      code: 1,
      msg: "成功",
      data: { lastpay: "1547394640856", lastheart: "1547613873755", state: "1" },
    }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const statusApp = createApp({ config, store, vmqClient: new VmqClient(config) });
    const res = await statusApp(new Request("http://adapter.local/status?ignored=1", { method: "POST" }));
    const body = await readJson<Record<string, unknown>>(res);
    expect(body).toEqual({
      code: 1,
      msg: "success",
      lastpay: "1547394640856",
      lastheart: "1547613873755",
      state: "1",
    });
    expect(seen).toHaveLength(1);

    const upstream = new URL(seen[0]);
    expect(upstream.origin).toBe("http://vmq.local");
    expect(upstream.pathname).toBe("/getState");
    expect(upstream.searchParams.has("ignored")).toBe(false);

    const t = upstream.searchParams.get("t");
    expect(t).toMatch(/^\d{13}$/);
    expect(upstream.searchParams.get("sign")).toBe(signVmqGetState(t || "", config.vmqKey));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("status normalizes vmq failures", async () => {
  const statusApp = createApp({
    config,
    store,
    vmqClient: {
      async createOrder() {
        throw new Error("unexpected createOrder");
      },
      qrcodeUrl() {
        return "";
      },
      async getState() {
        return new Response(JSON.stringify({ code: -1, msg: "监控端离线", data: null }), {
          headers: { "content-type": "application/json" },
        });
      },
    } as unknown as VmqClient,
  });

  const res = await statusApp(new Request("http://adapter.local/status"));
  expect(await readJson<Record<string, string | number>>(res)).toEqual({ code: -1, msg: "监控端离线" });
});

test("vmq notify probe returns success without weakening signed callbacks", async () => {
  const probe = await app(new Request("http://adapter.local/vmq/notify"));
  expect(await probe.text()).toBe("success");

  const bad = await app(new Request("http://adapter.local/vmq/notify?payId=O-1&sign=bad"));
  expect(bad.status).toBe(400);
  expect(await bad.text()).toBe("error_sign");
});

test("api order supports key auth", async () => {
  await app(formRequest("http://adapter.local/mapi.php", signedOrderParams()));
  const res = await app(new Request("http://adapter.local/api.php?act=order&pid=1000&key=epay-secret&out_trade_no=O-1"));
  const body = await readJson<Record<string, string | number>>(res);
  expect(body.code).toBe(1);
  expect(body.trade_status).toBe("WAIT_BUYER_PAY");
});

function signedOrderParams(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const params: Record<string, string> = {
    pid: "1000",
    type: "alipay",
    out_trade_no: "O-1",
    notify_url: "http://merchant.local/notify",
    return_url: "http://merchant.local/return",
    name: "Test Card",
    money: "10.00",
    param: "sku-1",
    sign_type: "MD5",
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete params[key];
    else params[key] = value;
  }
  params.sign = signEpay(params, config.epayKey);
  return params;
}

function fakeVmqClient(): VmqClient {
  return {
    async createOrder(input: { payId: string; type: number; price: string; timeOut: number }) {
      return {
        payId: input.payId,
        orderId: `VMQ-${input.payId}`,
        payType: input.type,
        price: input.price,
        reallyPrice: input.payId === "O-1" ? "10.01" : input.price,
        payUrl: `PAYURL-${input.payId}`,
        isAuto: 1,
        state: 0,
        timeOut: 5,
        date: Date.now(),
      };
    },
    qrcodeUrl(payUrl: string) {
      return `http://vmq.local/enQrcode?url=${encodeURIComponent(payUrl)}`;
    },
    async getState() {
      return new Response(JSON.stringify({ code: 1, msg: "成功", data: { state: 1 } }), {
        headers: { "content-type": "application/json" },
      });
    },
  } as VmqClient;
}

function formRequest(url: string, params: Record<string, string>): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
}

async function readJson<T>(response: Response): Promise<T> {
  return await response.json() as T;
}
