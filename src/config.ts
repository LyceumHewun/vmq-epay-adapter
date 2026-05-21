import type { PayType } from "./types";

export interface Config {
  epayPid: string;
  epayKey: string;
  vmqBaseUrl: string;
  vmqKey: string;
  vmqTimeoutMinutes: number;
  adapterBaseUrl: string;
  enabledPayTypes: PayType[];
  port: number;
  dbPath: string;
}

export function loadConfig(env: Record<string, string | undefined> = Bun.env): Config {
  const config = {
    epayPid: requireEnv(env, "EPAY_PID"),
    epayKey: requireEnv(env, "EPAY_KEY"),
    vmqBaseUrl: trimRightSlash(requireEnv(env, "VMQ_BASE_URL")),
    vmqKey: requireEnv(env, "VMQ_KEY"),
    vmqTimeoutMinutes: Number(env.VMQ_TIMEOUT_MINUTES ?? "5"),
    adapterBaseUrl: trimRightSlash(requireEnv(env, "ADAPTER_BASE_URL")),
    enabledPayTypes: parseEnabledPayTypes(env.ENABLED_PAY_TYPES),
    port: Number(env.PORT ?? "3000"),
    dbPath: env.DB_PATH ?? "./data/adapter.sqlite",
  };
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error("PORT must be a valid TCP port");
  }
  if (!Number.isInteger(config.vmqTimeoutMinutes) || config.vmqTimeoutMinutes < 1) {
    throw new Error("VMQ_TIMEOUT_MINUTES must be a positive integer");
  }
  return config;
}

function requireEnv(env: Record<string, string | undefined>, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
}

function trimRightSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function parseEnabledPayTypes(value: string | undefined): PayType[] {
  const raw = (value || "alipay,wxpay")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const unique = [...new Set(raw)];
  const enabled = unique.filter((item): item is PayType => item === "alipay" || item === "wxpay");
  if (enabled.length !== unique.length) {
    throw new Error("ENABLED_PAY_TYPES only supports alipay,wxpay");
  }
  if (enabled.length === 0) throw new Error("ENABLED_PAY_TYPES must enable at least one pay type");
  return enabled;
}
