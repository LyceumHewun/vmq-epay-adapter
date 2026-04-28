import { Database } from "bun:sqlite";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import type { EpayOrderRequest, NotifyStatus, OrderRecord, OrderState } from "./types";

export class OrderStore {
  private db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  findByOutTradeNo(outTradeNo: string): OrderRecord | null {
    return this.one("SELECT * FROM orders WHERE out_trade_no = ?", [outTradeNo]);
  }

  findByTradeNo(tradeNo: string): OrderRecord | null {
    return this.one("SELECT * FROM orders WHERE trade_no = ?", [tradeNo]);
  }

  findByVmqPayId(payId: string): OrderRecord | null {
    return this.findByOutTradeNo(payId);
  }

  createOrder(input: {
    request: EpayOrderRequest;
    tradeNo: string;
    vmqType: number;
    vmqOrderId: string;
    vmqPayUrl: string;
    reallyPrice: string;
    timeOut: number;
    rawParams: Record<string, string>;
  }): OrderRecord {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO orders (
          pid, trade_no, out_trade_no, type, vmq_type, name, money, param,
          notify_url, return_url, vmq_order_id, vmq_pay_url, vmq_really_price,
          vmq_time_out, state, notify_status, notify_attempts, notify_next_at,
          notify_last_result, created_at, paid_at, raw_request_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', 0, 0, '', ?, 0, ?)`,
      )
      .run(
        input.request.pid,
        input.tradeNo,
        input.request.out_trade_no,
        input.request.type,
        input.vmqType,
        input.request.name,
        input.request.money,
        input.request.param,
        input.request.notify_url,
        input.request.return_url,
        input.vmqOrderId,
        input.vmqPayUrl,
        input.reallyPrice,
        input.timeOut,
        now,
        JSON.stringify(input.rawParams),
      );
    const order = this.findByTradeNo(input.tradeNo);
    if (!order) throw new Error("created order not found");
    return order;
  }

  markPaid(order: OrderRecord): OrderRecord {
    const paidAt = order.paid_at || Date.now();
    this.db
      .query(
        `UPDATE orders
         SET state = 'paid', paid_at = ?, notify_status = CASE WHEN notify_status = 'success' THEN notify_status ELSE 'pending' END
         WHERE id = ?`,
      )
      .run(paidAt, order.id);
    const updated = this.findByTradeNo(order.trade_no);
    if (!updated) throw new Error("paid order not found");
    return updated;
  }

  markNotifyResult(order: OrderRecord, success: boolean, result: string): void {
    const attempts = order.notify_attempts + 1;
    const nextAt = success ? 0 : Date.now() + retryDelayMs(attempts);
    const status: NotifyStatus = success ? "success" : "failed";
    this.db
      .query(
        `UPDATE orders
         SET notify_status = ?, notify_attempts = ?, notify_next_at = ?, notify_last_result = ?
         WHERE id = ?`,
      )
      .run(status, attempts, nextAt, result.slice(0, 500), order.id);
  }

  listDueNotifications(limit = 20): OrderRecord[] {
    return this.db
      .query(
        `SELECT * FROM orders
         WHERE state = 'paid'
           AND notify_status != 'success'
           AND notify_url != ''
           AND notify_next_at <= ?
         ORDER BY paid_at ASC
         LIMIT ?`,
      )
      .all(Date.now(), limit) as OrderRecord[];
  }

  private one(sql: string, params: (string | number)[]): OrderRecord | null {
    return (this.db.query(sql).get(...params) as OrderRecord | null) ?? null;
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pid TEXT NOT NULL,
        trade_no TEXT NOT NULL UNIQUE,
        out_trade_no TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        vmq_type INTEGER NOT NULL,
        name TEXT NOT NULL,
        money TEXT NOT NULL,
        param TEXT NOT NULL,
        notify_url TEXT NOT NULL,
        return_url TEXT NOT NULL,
        vmq_order_id TEXT NOT NULL,
        vmq_pay_url TEXT NOT NULL,
        vmq_really_price TEXT NOT NULL,
        vmq_time_out INTEGER NOT NULL,
        state TEXT NOT NULL,
        notify_status TEXT NOT NULL,
        notify_attempts INTEGER NOT NULL,
        notify_next_at INTEGER NOT NULL,
        notify_last_result TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        paid_at INTEGER NOT NULL,
        raw_request_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orders_state_notify ON orders(state, notify_status, notify_next_at);
    `);
  }
}

export function isSameOrderRequest(order: OrderRecord, request: EpayOrderRequest): boolean {
  return (
    order.pid === request.pid &&
    order.type === request.type &&
    order.name === request.name &&
    order.money === request.money &&
    order.param === request.param &&
    order.notify_url === request.notify_url &&
    order.return_url === request.return_url
  );
}

export function stateToTradeStatus(state: OrderState): string {
  if (state === "paid") return "TRADE_SUCCESS";
  if (state === "closed") return "TRADE_CLOSED";
  return "WAIT_BUYER_PAY";
}

function retryDelayMs(attempts: number): number {
  return Math.min(60 * 60 * 1000, Math.max(30_000, 30_000 * 2 ** Math.min(attempts - 1, 7)));
}
