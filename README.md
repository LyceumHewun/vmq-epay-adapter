# Bun 易支付到 v免签适配层

发卡平台按易支付 V1 接口请求本服务，本服务转发到 v免签，并把 v免签回调转换回易支付通知。

## 运行

```bash
bun install
cp .env.example .env
bun run dev
```

## 必填配置

- `EPAY_PID`：发卡平台里填写的商户 ID
- `EPAY_KEY`：发卡平台里填写的易支付商户密钥
- `VMQ_BASE_URL`：v免签地址，例如 `http://localhost:8080`
- `VMQ_KEY`：v免签后台通讯密钥
- `VMQ_TIMEOUT_MINUTES`：v免签订单有效期，单位分钟，默认 `5`
- `ADAPTER_BASE_URL`：本适配层外网地址
- `ENABLED_PAY_TYPES`：启用通道，默认 `alipay,wxpay`，可填 `alipay` 或 `wxpay`
- `PORT`：适配层监听端口
- `DB_PATH`：SQLite 数据库路径

## 接口

- `/submit.php`：易支付页面支付入口
- `/mapi.php`：易支付 API 支付入口
- `/api.php?act=order`：订单查询，支持 `key=EPAY_KEY` 或签名
- `/api.php?act=query`：商户连通性查询
- `/status`：转接 v免签 `/getState`，自动生成 v免签所需的 `t` 和 `sign`
- `/vmq/notify`：配置给 v免签的异步回调
- `/vmq/return`：配置给 v免签的同步回调

## `/status` 使用说明

查询 v免签监控端状态。本接口支持 `GET` 或 `POST`，调用方不需要传任何参数，适配层会自动生成 v免签的 `t`、`sign`。

### 请求示例

```text
GET /status
```

成功时返回：

```json
{
  "code": 1,
  "msg": "success",
  "lastpay": "1547394640856",
  "lastheart": "1547613873755",
  "state": "1"
}
```

失败时返回：

```json
{
  "code": -1,
  "msg": "Vmq getState failed"
}
```

发卡平台里把易支付网关地址填成本服务地址即可。
