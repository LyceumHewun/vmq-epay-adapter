import type { OrderRecord, PayType } from "./types";

export function paymentPage(order: OrderRecord, qrcodeUrl: string, returnUrl: string): string {
  const expireAt = order.created_at + order.vmq_time_out * 60_000;
  const remainingMs = Math.max(0, expireAt - Date.now());
  const isExpired = order.state === "closed" || (order.state === "pending" && remainingMs === 0);
  const title = order.state === "paid" ? "支付完成" : isExpired ? "订单已过期" : "订单支付";
  const status = order.state === "paid" ? "已支付" : isExpired ? "已过期" : "待支付";
  const payAmount = order.vmq_really_price || order.money;
  const amountAdjusted = payAmount !== order.money;
  const qr = order.state === "paid"
    ? `<a class="button" href="${escapeAttr(returnUrl)}">返回商户</a>`
    : `<div class="qr-box${isExpired ? " expired" : ""}" data-qr-box>
        <img class="qr" src="${escapeAttr(qrcodeUrl)}" alt="支付二维码">
        <div class="expired-mask">订单已过期</div>
      </div>`;
  const amountNotice = `请务必按实付金额 ¥${payAmount} 付款，金额不一致会导致系统无法识别到账。`;
  const countdown = order.state === "pending"
    ? `<div class="countdown${isExpired ? " expired" : ""}" data-countdown data-expire-at="${expireAt}">${isExpired ? "订单已过期" : `剩余支付时间 ${formatRemainingTime(remainingMs)}`}</div>`
    : "";
  const pendingHint = isExpired ? "订单已过期，请返回商户重新下单。" : "请用对应 App 扫码支付。支付成功后页面会自动更新。";
  const pollScript = order.state === "pending" ? `
    <script>
      const statusEl = document.querySelector("[data-status]");
      const qrWrap = document.querySelector("[data-qr-wrap]");
      const qrBox = document.querySelector("[data-qr-box]");
      const hintEl = document.querySelector("[data-hint]");
      const countdownEl = document.querySelector("[data-countdown]");
      const expireAt = Number(countdownEl?.dataset.expireAt || "0");
      let expired = ${isExpired ? "true" : "false"};
      let completed = false;
      function formatRemaining(ms) {
        const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
        const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
        const seconds = String(totalSeconds % 60).padStart(2, "0");
        return minutes + ":" + seconds;
      }
      function expireOrder() {
        if (completed) return;
        if (expired) return;
        expired = true;
        statusEl.textContent = "已过期";
        qrBox?.classList.add("expired");
        countdownEl?.classList.add("expired");
        if (countdownEl) countdownEl.textContent = "订单已过期";
        hintEl.textContent = "订单已过期，请返回商户重新下单。";
      }
      function updateCountdown() {
        if (completed) return;
        if (!countdownEl || !expireAt) return;
        const remaining = expireAt - Date.now();
        if (remaining <= 0) {
          expireOrder();
          return;
        }
        countdownEl.textContent = "剩余支付时间 " + formatRemaining(remaining);
      }
      async function pollOrder() {
        try {
          const res = await fetch("/pay-status/${encodeURIComponent(order.trade_no)}", { cache: "no-store" });
          const data = await res.json();
          if (data.state === "paid") {
            completed = true;
            statusEl.textContent = "已支付";
            qrWrap.innerHTML = '<a class="button" href="${escapeJs(returnUrl)}">返回商户</a>';
            hintEl.textContent = "支付已到账，正在返回商户...";
            window.setTimeout(() => window.location.href = "${escapeJs(returnUrl)}", 1200);
          } else if (data.state === "closed") {
            expireOrder();
          }
        } catch (_) {}
      }
      window.setInterval(updateCountdown, 1000);
      window.setInterval(pollOrder, 3000);
      updateCountdown();
      pollOrder();
    </script>
  ` : "";

  return page(title, `
    <main class="panel">
      <div class="topline" data-status>${escapeHtml(status)}</div>
      <h1>${escapeHtml(order.name)}</h1>
      <div class="amount-label">实付金额</div>
      <div class="money">¥${escapeHtml(payAmount)}</div>
      ${amountAdjusted ? `<div class="sub-money">订单金额 ¥${escapeHtml(order.money)}，为避免同金额冲突已调整实付金额</div>` : ""}
      ${order.state === "pending" && !isExpired ? `<div class="warning">${escapeHtml(amountNotice)}</div>` : ""}
      ${countdown}
      <div data-qr-wrap>${qr}</div>
      <dl>
        <div><dt>商户订单</dt><dd>${escapeHtml(order.out_trade_no)}</dd></div>
        <div><dt>支付方式</dt><dd>${order.type === "alipay" ? "支付宝" : "微信"}</dd></div>
        <div><dt>订单号</dt><dd>${escapeHtml(order.trade_no)}</dd></div>
      </dl>
      ${order.state === "pending" ? `<p class="hint" data-hint>${escapeHtml(pendingHint)}</p>` : ""}
    </main>
    ${pollScript}
  `);
}

export function unsupportedPayTypePage(type: string, enabledPayTypes: PayType[]): string {
  const enabledLabels = enabledPayTypes.map(payTypeLabel).join("、");
  const message = `不支持这个支付方式：${type || "未指定"}。当前可用：${enabledLabels}`;
  return page("不支持支付方式", `
    <main class="panel">
      <div class="topline error">支付方式不可用</div>
      <h1>不支持这个支付方式</h1>
      <div class="warning">${escapeHtml(message)}</div>
      <p class="hint">请返回商户页面，选择可用支付方式后重新下单。</p>
    </main>
    <dialog class="notice-dialog" data-unsupported-dialog>
      <div class="dialog-title">不支持这个支付方式</div>
      <p>${escapeHtml(message)}</p>
      <button data-unsupported-dialog-ok>我知道了</button>
    </dialog>
    <script>
      const dialog = document.querySelector("[data-unsupported-dialog]");
      const ok = document.querySelector("[data-unsupported-dialog-ok]");
      if (dialog && typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        alert("${escapeJs(message)}");
      }
      ok?.addEventListener("click", () => dialog.close());
    </script>
  `);
}

export function choosePayTypePage(params: Record<string, string>, enabledPayTypes: PayType[], action = "/submit.php"): string {
  const hidden = Object.entries(params)
    .map(([key, value]) => `<input type="hidden" name="${escapeAttr(key)}" value="${escapeAttr(value)}">`)
    .join("");
  const buttons = enabledPayTypes
    .map((type) => `<button name="selected_type" value="${type}">${payTypeLabel(type)}</button>`)
    .join("");
  return page("选择支付方式", `
    <main class="panel">
      <div class="topline">选择支付方式</div>
      <h1>${escapeHtml(params.name || "订单支付")}</h1>
      <div class="amount-label">订单金额</div>
      <div class="money">¥${escapeHtml(params.money || "0.00")}</div>
      <form method="post" action="${escapeAttr(action)}" class="choices">
        ${hidden}
        ${buttons}
      </form>
    </main>
  `);
}

export function errorPage(message: string): string {
  return page("支付错误", `
    <main class="panel">
      <div class="topline error">支付错误</div>
      <h1>${escapeHtml(message)}</h1>
    </main>
  `);
}

export function payTypeLabel(type: PayType): string {
  return type === "alipay" ? "支付宝" : "微信";
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: Arial, "Microsoft YaHei", sans-serif;
      background: #f4f6f8;
      color: #17202a;
    }
    .panel {
      width: min(420px, calc(100vw - 32px));
      padding: 28px;
      border: 1px solid #d9e0e7;
      border-radius: 8px;
      background: #fff;
      text-align: center;
      box-shadow: 0 12px 36px rgba(20, 35, 55, .08);
    }
    .topline { color: #0f766e; font-size: 14px; font-weight: 700; }
    .topline.error { color: #b42318; }
    h1 { margin: 12px 0; font-size: 22px; line-height: 1.35; overflow-wrap: anywhere; }
    .amount-label { margin-top: 12px; color: #607085; font-size: 13px; }
    .money { margin: 4px 0 10px; font-size: 34px; font-weight: 700; }
    .sub-money { margin: -2px 0 18px; color: #607085; font-size: 14px; }
    .warning {
      margin: -8px 0 18px;
      padding: 10px 12px;
      border: 1px solid #f2c94c;
      border-radius: 6px;
      background: #fff8db;
      color: #7a4d00;
      font-size: 14px;
      line-height: 1.55;
      text-align: left;
    }
    .countdown {
      margin: 0 0 14px;
      color: #0f766e;
      font-size: 15px;
      font-weight: 700;
    }
    .countdown.expired { color: #b42318; }
    .qr-box {
      position: relative;
      width: 240px;
      height: 240px;
      margin: 0 auto;
    }
    .qr { width: 240px; height: 240px; border: 1px solid #d9e0e7; border-radius: 8px; transition: filter .2s ease; }
    .expired-mask {
      position: absolute;
      inset: 0;
      display: none;
      align-items: center;
      justify-content: center;
      border-radius: 8px;
      background: rgba(255, 255, 255, .68);
      color: #b42318;
      font-size: 20px;
      font-weight: 700;
    }
    .qr-box.expired .qr { filter: blur(7px) grayscale(1); }
    .qr-box.expired .expired-mask { display: flex; }
    dl { margin: 22px 0 0; text-align: left; }
    dl div { display: flex; justify-content: space-between; gap: 16px; padding: 8px 0; border-top: 1px solid #edf1f5; }
    dt { color: #607085; }
    dd { margin: 0; max-width: 240px; overflow-wrap: anywhere; text-align: right; }
    .hint { color: #607085; font-size: 14px; }
    .choices { display: grid; gap: 12px; margin-top: 20px; }
    .notice-dialog {
      width: min(360px, calc(100vw - 32px));
      border: 0;
      border-radius: 8px;
      padding: 24px;
      text-align: center;
      color: #17202a;
    }
    .notice-dialog::backdrop { background: rgba(12, 18, 28, .55); }
    .dialog-title { font-size: 18px; font-weight: 700; }
    button, .button {
      display: block;
      width: 100%;
      padding: 12px 16px;
      border: 0;
      border-radius: 6px;
      background: #0f766e;
      color: white;
      text-decoration: none;
      font-size: 16px;
      cursor: pointer;
    }
  </style>
</head>
<body>${body}</body>
</html>`;
}

function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char] ?? char);
}

function escapeAttr(input: string): string {
  return escapeHtml(input);
}

function escapeJs(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r");
}

function formatRemainingTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}
