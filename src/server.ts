import { loadConfig, type Config } from "./config";
import { isSameOrderRequest, OrderStore, stateToTradeStatus } from "./db";
import { errorPage, choosePayTypePage, paymentPage, unsupportedPayTypePage } from "./html";
import { signEpay, verifyEpaySign, verifyVmqCallback } from "./signature";
import type { EpayOrderRequest, OrderRecord, PayType } from "./types";
import { VmqClient } from "./vmq";

type Params = Record<string, string>;

interface AppDeps {
  config: Config;
  store: OrderStore;
  vmqClient: VmqClient;
}

const INTERNAL_SIGN_EXCLUDES = ["selected_type"];

export function createApp(deps: AppDeps): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/submit.php") return handleSubmit(request, deps);
      if (url.pathname === "/mapi.php") return handleMapi(request, deps);
      if (url.pathname === "/api.php") return handleApi(request, deps);
      if (url.pathname === "/status") return handleStatus(deps);
      if (url.pathname === "/vmq/notify") return handleVmqNotify(request, deps);
      if (url.pathname === "/vmq/return") return handleVmqReturn(request, deps);
      if (url.pathname.startsWith("/qr/")) return handleQr(url, deps);
      if (url.pathname.startsWith("/pay/")) return handlePayPage(url, deps);
      if (url.pathname.startsWith("/pay-status/")) return handlePayStatus(url, deps);
      if (url.pathname === "/health") {
        return json({ code: 1, msg: "ok", pay_type: enabledPayTypes(deps.config).join(",") });
      }
      return json({ code: -1, msg: "not found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : "internal error";
      return json({ code: -1, msg: message }, 500);
    }
  };
}

async function handleSubmit(request: Request, deps: AppDeps): Promise<Response> {
  const params = await readParams(request);
  const baseValidation = validateBaseEpay(params, deps.config);
  if (baseValidation) return html(errorPage(baseValidation), 400);

  const selectedType = params.type || params.selected_type;
  if (!selectedType) return html(choosePayTypePage(stripInternalParams(params), enabledPayTypes(deps.config)));

  const normalized = { ...params, type: selectedType };
  const orderRequest = parseEpayOrder(normalized, deps.config, true);
  if (typeof orderRequest === "string" && orderRequest.startsWith("pay type disabled:")) {
    return html(unsupportedPayTypePage(selectedType, enabledPayTypes(deps.config)), 400);
  }
  if (typeof orderRequest === "string") return html(errorPage(orderRequest), 400);

  const result = await getOrCreateOrder(orderRequest, params, deps);
  if (typeof result === "string") return html(errorPage(result), 400);
  return redirect(`${deps.config.adapterBaseUrl}/pay/${encodeURIComponent(result.trade_no)}`);
}

async function handleMapi(request: Request, deps: AppDeps): Promise<Response> {
  const params = await readParams(request);
  const orderRequest = parseEpayOrder(params, deps.config);
  if (typeof orderRequest === "string") return json({ code: -1, msg: orderRequest });

  const result = await getOrCreateOrder(orderRequest, params, deps);
  if (typeof result === "string") return json({ code: -1, msg: result });

  return json({
    code: 1,
    msg: "success",
    trade_no: result.trade_no,
    out_trade_no: result.out_trade_no,
    qrcode: `${deps.config.adapterBaseUrl}/qr/${encodeURIComponent(result.trade_no)}`,
    payurl: `${deps.config.adapterBaseUrl}/pay/${encodeURIComponent(result.trade_no)}`,
  });
}

async function handleApi(request: Request, deps: AppDeps): Promise<Response> {
  const params = await readParams(request);
  const act = params.act || "";
  if (act === "query") {
    if (!validateApiAuth(params, deps.config)) return json({ code: -1, msg: "auth failed" });
    return json({ code: 1, msg: "success", pid: deps.config.epayPid, pay_type: enabledPayTypes(deps.config).join(",") });
  }

  if (act === "order") {
    if (!validateApiAuth(params, deps.config)) return json({ code: -1, msg: "auth failed" });
    const order = params.trade_no
      ? deps.store.findByTradeNo(params.trade_no)
      : params.out_trade_no
        ? deps.store.findByOutTradeNo(params.out_trade_no)
        : null;
    if (!order) return json({ code: -1, msg: "order not found" });
    return json({ code: 1, msg: "success", ...epayOrderPayload(order, deps.config) });
  }

  return json({ code: -1, msg: `unsupported act: ${act || "empty"}` });
}

async function handleStatus(deps: AppDeps): Promise<Response> {
  const upstream = await deps.vmqClient.getState();
  const body = await upstream.text();
  let parsed: { code?: number; msg?: string; data?: Record<string, string | number> | null };
  try {
    parsed = JSON.parse(body);
  } catch {
    return json({ code: -1, msg: `Vmq returned non-JSON response: ${body.slice(0, 200)}` }, 502);
  }

  if (!upstream.ok || parsed.code !== 1 || !parsed.data) {
    return json({ code: -1, msg: parsed.msg || "Vmq getState failed" });
  }

  return json({
    code: 1,
    msg: "success",
    lastpay: parsed.data.lastpay,
    lastheart: parsed.data.lastheart,
    state: parsed.data.state,
  });
}

async function handleVmqNotify(request: Request, deps: AppDeps): Promise<Response> {
  const params = await readParams(request);
  if (isVmqProbe(params)) return text("success");
  const order = await acceptVmqCallback(params, deps);
  if (typeof order === "string") return text(order, 400);
  queueNotify(order, deps);
  return text("success");
}

async function handleVmqReturn(request: Request, deps: AppDeps): Promise<Response> {
  const params = await readParams(request);
  if (isVmqProbe(params)) return text("success");
  const order = await acceptVmqCallback(params, deps);
  if (typeof order === "string") return html(errorPage(order), 400);
  queueNotify(order, deps);
  const returnUrl = signedMerchantUrl(order.return_url, epayOrderPayload(order, deps.config), deps.config);
  return redirect(returnUrl);
}

function handlePayPage(url: URL, deps: AppDeps): Response {
  const tradeNo = decodeURIComponent(url.pathname.slice("/pay/".length));
  const order = deps.store.findByTradeNo(tradeNo);
  if (!order) return html(errorPage("订单不存在"), 404);
  const returnUrl = order.return_url
    ? signedMerchantUrl(order.return_url, epayOrderPayload(order, deps.config), deps.config)
    : deps.config.adapterBaseUrl;
  return html(paymentPage(order, `/qr/${encodeURIComponent(order.trade_no)}`, returnUrl));
}

function handlePayStatus(url: URL, deps: AppDeps): Response {
  const tradeNo = decodeURIComponent(url.pathname.slice("/pay-status/".length));
  const order = deps.store.findByTradeNo(tradeNo);
  if (!order) return json({ code: -1, msg: "order not found" }, 404);
  return json({
    code: 1,
    trade_no: order.trade_no,
    out_trade_no: order.out_trade_no,
    state: order.state,
    trade_status: stateToTradeStatus(order.state),
  });
}

async function handleQr(url: URL, deps: AppDeps): Promise<Response> {
  const tradeNo = decodeURIComponent(url.pathname.slice("/qr/".length));
  const order = deps.store.findByTradeNo(tradeNo);
  if (!order) return text("order not found", 404);

  const upstream = await fetch(deps.vmqClient.qrcodeUrl(order.vmq_pay_url));
  if (!upstream.ok || !upstream.body) {
    return text("qrcode unavailable", 502);
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "content-type": upstream.headers.get("content-type") || "image/png",
      "cache-control": "no-store",
    },
  });
}

async function getOrCreateOrder(
  request: EpayOrderRequest,
  rawParams: Params,
  deps: AppDeps,
): Promise<OrderRecord | string> {
  const existing = deps.store.findByOutTradeNo(request.out_trade_no);
  if (existing) {
    if (!isSameOrderRequest(existing, request)) return "duplicate out_trade_no conflict";
    return existing;
  }

  const vmqType = epayTypeToVmqType(request.type);
  try {
    const data = await deps.vmqClient.createOrder({
      payId: request.out_trade_no,
      param: request.param,
      type: vmqType,
      price: request.money,
      timeOut: deps.config.vmqTimeoutMinutes,
    });
    return deps.store.createOrder({
      request,
      tradeNo: data.orderId,
      vmqType,
      vmqOrderId: data.orderId,
      vmqPayUrl: data.payUrl,
      reallyPrice: String(data.reallyPrice),
      timeOut: Number(data.timeOut || deps.config.vmqTimeoutMinutes),
      rawParams,
    });
  } catch (error) {
    return error instanceof Error ? error.message : "Vmq createOrder failed";
  }
}

async function acceptVmqCallback(params: Params, deps: AppDeps): Promise<OrderRecord | string> {
  if (!verifyVmqCallback(params, deps.config.vmqKey)) return "error_sign";
  const order = deps.store.findByVmqPayId(params.payId || "");
  if (!order) return "order_not_found";
  return deps.store.markPaid(order);
}

export async function deliverDueNotifications(deps: AppDeps): Promise<void> {
  const due = deps.store.listDueNotifications();
  await Promise.all(due.map((order) => deliverMerchantNotify(order, deps)));
}

async function deliverMerchantNotify(order: OrderRecord, deps: AppDeps): Promise<void> {
  if (!order.notify_url) return;
  const payload = epayOrderPayload(order, deps.config);
  const url = signedMerchantUrl(order.notify_url, payload, deps.config);
  try {
    const response = await fetch(url);
    const body = await response.text();
    deps.store.markNotifyResult(order, body.trim().toLowerCase() === "success", `${response.status} ${body}`);
  } catch (error) {
    deps.store.markNotifyResult(order, false, error instanceof Error ? error.message : "notify failed");
  }
}

function queueNotify(order: OrderRecord, deps: AppDeps): void {
  setTimeout(() => {
    deliverMerchantNotify(order, deps).catch(() => undefined);
  }, 0);
}

function parseEpayOrder(params: Params, config: Config, skipBaseValidation = false): EpayOrderRequest | string {
  if (!skipBaseValidation) {
    const baseValidation = validateBaseEpay(params, config);
    if (baseValidation) return baseValidation;
  }

  const payType = normalizePayType(params.type);
  if (!payType) return `unsupported pay type: ${params.type || "empty"}`;
  if (!enabledPayTypes(config).includes(payType)) return `pay type disabled: ${payType}`;
  if (!params.out_trade_no) return "out_trade_no is required";
  if (!params.notify_url) return "notify_url is required";
  if (!params.return_url) return "return_url is required";
  if (!params.name) return "name is required";
  if (!isValidMoney(params.money)) return "money is invalid";

  return {
    pid: params.pid,
    type: payType,
    out_trade_no: params.out_trade_no,
    notify_url: params.notify_url,
    return_url: params.return_url,
    name: params.name,
    money: params.money,
    param: params.param || "",
    sign: params.sign,
    sign_type: (params.sign_type || "MD5").toUpperCase(),
  };
}

function validateBaseEpay(params: Params, config: Config): string | null {
  if (params.pid !== config.epayPid) return "pid mismatch";
  if ((params.sign_type || "MD5").toUpperCase() !== "MD5") return "only MD5 sign_type is supported";
  if (!verifyEpaySign(params, config.epayKey, INTERNAL_SIGN_EXCLUDES)) return "sign error";
  return null;
}

function validateApiAuth(params: Params, config: Config): boolean {
  if (params.pid !== config.epayPid) return false;
  if (params.key && params.key === config.epayKey) return true;
  return verifyEpaySign(params, config.epayKey, ["key"]);
}

function isVmqProbe(params: Params): boolean {
  return !params.payId && !params.sign;
}

function epayOrderPayload(order: OrderRecord, config: Config): Params {
  return {
    pid: config.epayPid,
    trade_no: order.trade_no,
    out_trade_no: order.out_trade_no,
    type: order.type,
    name: order.name,
    money: order.money,
    trade_status: stateToTradeStatus(order.state),
    param: order.param,
  };
}

function signedMerchantUrl(base: string, payload: Params, config: Config): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(payload)) url.searchParams.set(key, value);
  url.searchParams.set("sign", signEpay(payload, config.epayKey));
  url.searchParams.set("sign_type", "MD5");
  return url.toString();
}

async function readParams(request: Request): Promise<Params> {
  const url = new URL(request.url);
  const params: Params = {};
  for (const [key, value] of url.searchParams) params[key] = value;

  if (request.method !== "GET" && request.method !== "HEAD") {
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      for (const [key, value] of form) params[key] = typeof value === "string" ? value : value.name;
    } else if (contentType.includes("application/json")) {
      const jsonBody = await request.json();
      if (jsonBody && typeof jsonBody === "object") {
        for (const [key, value] of Object.entries(jsonBody)) params[key] = String(value ?? "");
      }
    }
  }

  return params;
}

function stripInternalParams(params: Params): Params {
  const result = { ...params };
  delete result.selected_type;
  return result;
}

function normalizePayType(value: string | undefined): PayType | null {
  if (value === "alipay" || value === "2") return "alipay";
  if (value === "wxpay" || value === "wechat" || value === "1") return "wxpay";
  return null;
}

function epayTypeToVmqType(type: PayType): number {
  return type === "wxpay" ? 1 : 2;
}

function enabledPayTypes(config: Config): PayType[] {
  return config.enabledPayTypes?.length ? config.enabledPayTypes : ["alipay", "wxpay"];
}

function isValidMoney(value: string | undefined): value is string {
  if (!value || !/^\d+(\.\d{1,2})?$/.test(value)) return false;
  return Number(value) > 0;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function text(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

if (import.meta.main) {
  const config = loadConfig();
  const store = new OrderStore(config.dbPath);
  const vmqClient = new VmqClient(config);
  const deps = { config, store, vmqClient };

  setInterval(() => {
    deliverDueNotifications(deps).catch((error) => console.error("notify retry failed", error));
  }, 30_000);

  Bun.serve({
    port: config.port,
    fetch: createApp(deps),
  });
  console.log(`vmq-epay-adapter listening on ${config.adapterBaseUrl}`);
}
