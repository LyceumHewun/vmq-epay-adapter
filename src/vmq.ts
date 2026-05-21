import type { Config } from "./config";
import { signVmqCreateOrder, signVmqGetState } from "./signature";
import type { VmqCreateOrderData } from "./types";

export class VmqClient {
  constructor(private readonly config: Config) {}

  async createOrder(input: {
    payId: string;
    param: string;
    type: number;
    price: string;
    timeOut: number;
  }): Promise<VmqCreateOrderData> {
    const url = new URL("/createOrder", this.config.vmqBaseUrl);
    url.searchParams.set("payId", input.payId);
    url.searchParams.set("param", input.param);
    url.searchParams.set("type", String(input.type));
    url.searchParams.set("price", input.price);
    url.searchParams.set("timeOut", String(input.timeOut));
    url.searchParams.set("notifyUrl", `${this.config.adapterBaseUrl}/vmq/notify`);
    url.searchParams.set("returnUrl", `${this.config.adapterBaseUrl}/vmq/return`);
    url.searchParams.set("isHtml", "0");
    url.searchParams.set(
      "sign",
      signVmqCreateOrder(input.payId, input.param, input.type, input.price, this.config.vmqKey),
    );

    const response = await fetch(url);
    const body = await response.text();
    if (!response.ok) throw new Error(`Vmq HTTP ${response.status}: ${body.slice(0, 200)}`);

    let parsed: { code?: number; msg?: string; data?: VmqCreateOrderData };
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(`Vmq returned non-JSON response: ${body.slice(0, 200)}`);
    }

    if (parsed.code !== 1 || !parsed.data) {
      throw new Error(parsed.msg || "Vmq createOrder failed");
    }
    return parsed.data;
  }

  qrcodeUrl(payUrl: string): string {
    const url = new URL("/enQrcode", this.config.vmqBaseUrl);
    url.searchParams.set("url", payUrl);
    return url.toString();
  }

  async getState(): Promise<Response> {
    const t = String(Date.now());
    const url = new URL("/getState", this.config.vmqBaseUrl);
    url.searchParams.set("t", t);
    url.searchParams.set("sign", signVmqGetState(t, this.config.vmqKey));
    return await fetch(url);
  }
}
