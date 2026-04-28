export type PayType = "alipay" | "wxpay";
export type OrderState = "pending" | "paid" | "closed";
export type NotifyStatus = "pending" | "success" | "failed";

export interface EpayOrderRequest {
  pid: string;
  type: PayType;
  out_trade_no: string;
  notify_url: string;
  return_url: string;
  name: string;
  money: string;
  param: string;
  sign: string;
  sign_type: string;
}

export interface OrderRecord {
  id: number;
  pid: string;
  trade_no: string;
  out_trade_no: string;
  type: PayType;
  vmq_type: number;
  name: string;
  money: string;
  param: string;
  notify_url: string;
  return_url: string;
  vmq_order_id: string;
  vmq_pay_url: string;
  vmq_really_price: string;
  vmq_time_out: number;
  state: OrderState;
  notify_status: NotifyStatus;
  notify_attempts: number;
  notify_next_at: number;
  notify_last_result: string;
  created_at: number;
  paid_at: number;
  raw_request_json: string;
}

export interface VmqCreateOrderData {
  payId: string;
  orderId: string;
  payType: number;
  price: number | string;
  reallyPrice: number | string;
  payUrl: string;
  isAuto: number;
  state: number;
  timeOut: number;
  date: number;
}
