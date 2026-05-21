import { createHash, timingSafeEqual } from "node:crypto";

export type SignableParams = Record<string, string | number | null | undefined>;

const SIGN_EXCLUDED_KEYS = new Set(["sign", "sign_type"]);

export function md5(input: string): string {
  return createHash("md5").update(input, "utf8").digest("hex");
}

export function epaySignContent(
  params: SignableParams,
  extraExcludedKeys: Iterable<string> = [],
): string {
  const excluded = new Set([...SIGN_EXCLUDED_KEYS, ...extraExcludedKeys]);
  return Object.entries(params)
    .filter(([key, value]) => !excluded.has(key) && value !== undefined && value !== null && String(value) !== "")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join("&");
}

export function signEpay(
  params: SignableParams,
  key: string,
  extraExcludedKeys: Iterable<string> = [],
): string {
  return md5(epaySignContent(params, extraExcludedKeys) + key);
}

export function verifyEpaySign(
  params: SignableParams,
  key: string,
  extraExcludedKeys: Iterable<string> = [],
): boolean {
  const received = String(params.sign ?? "").toLowerCase();
  if (!received) return false;
  return safeEqual(received, signEpay(params, key, extraExcludedKeys));
}

export function signVmqCreateOrder(
  payId: string,
  param: string,
  type: number,
  price: string,
  key: string,
): string {
  return md5(`${payId}${param}${type}${price}${key}`);
}

export function signVmqCallback(
  payId: string,
  param: string,
  type: string | number,
  price: string,
  reallyPrice: string,
  key: string,
): string {
  return md5(`${payId}${param}${type}${price}${reallyPrice}${key}`);
}

export function signVmqGetState(t: string | number, key: string): string {
  return md5(`${t}${key}`);
}

export function verifyVmqCallback(params: SignableParams, key: string): boolean {
  const received = String(params.sign ?? "").toLowerCase();
  if (!received) return false;
  const expected = signVmqCallback(
    String(params.payId ?? ""),
    String(params.param ?? ""),
    String(params.type ?? ""),
    String(params.price ?? ""),
    String(params.reallyPrice ?? ""),
    key,
  );
  return safeEqual(received, expected);
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
