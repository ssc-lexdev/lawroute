// Runtime configuration. Read lazily so tests can override process.env.
function int(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return def;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

export const VERSION = "0.1.0";

export function isProduction(): boolean {
  return process.env.VERCEL_ENV === "production" || process.env.APP_ENV === "production";
}

export const config = {
  get baseUrl() {
    return (process.env.APP_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
  },
  get exchangeEnabled() {
    return (process.env.EXCHANGE_ENABLED ?? "true").toLowerCase() !== "false";
  },
  get starterCredits() { return int("STARTER_CREDITS", 3); },
  get dailyContributionCap() { return int("DAILY_CONTRIBUTION_CREDIT_CAP", 4); },
  get dailyRetrievalCap() { return int("DAILY_PAID_RETRIEVAL_CAP", 10); },
  get registrationsPerMinute() { return int("REGISTRATIONS_PER_MINUTE_PER_CLIENT", 10); },
  get searchesPerMinute() { return int("SEARCHES_PER_MINUTE_PER_CLIENT", 30); },
  get agentCallsPerMinute() { return int("AGENT_CALLS_PER_MINUTE", 60); },
  get retentionDays() { return int("RETENTION_DAYS", 90); },
  get registrationKeyTtlSeconds() { return int("REGISTRATION_KEY_TTL_SECONDS", 86400); },
  maxBodyBytes: 4096,
};

const devRateSecret = crypto.randomUUID() + crypto.randomUUID();

export function rateLimitSecret(): string {
  const s = process.env.RATE_LIMIT_SECRET;
  if (s && s.length >= 32) return s;
  if (isProduction()) throw new Error("RATE_LIMIT_SECRET missing");
  return devRateSecret;
}
