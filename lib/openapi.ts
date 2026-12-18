// Hand-maintained OpenAPI 3.1 description of the implemented API.
// tests/openapi.test.ts checks every documented operation has a route handler.
import { config, VERSION } from "./config";
import { BASIS_DATE } from "./calc";
import { categories, channels, methods, objectives, outcomes, sources, statutes, topics } from "./registry";

const e = (xs: string[]) => ({ type: "string", enum: xs });
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const errResp = (desc: string) => ({ description: desc, content: { "application/json": { schema: ref("Error") } } });
const ok = (desc: string, schema: object, example?: object) => ({
  description: desc,
  content: { "application/json": { schema, ...(example ? { example } : {}) } },
});
const body = (schema: object, example: object) => ({ required: true, content: { "application/json": { schema, example } } });
const auth = [{ agentToken: [] }];

const DATE = { type: "string", format: "date" };
function calcOp(operationId: string, summary: string, schema: object, example: object) {
  return {
    post: {
      summary: `${summary} Free, no auth. Deterministic; inputs are not stored. Basis date ${BASIS_DATE}: statutes and public-holiday rules in force on that date.`,
      operationId, security: [], tags: ["calculators"],
      requestBody: body({ type: "object", additionalProperties: false, ...schema }, example),
      responses: { "200": ok("Result (includes basis_date, steps, legal_basis)", { type: "object" }), "422": errResp("Validation failed or outside coverage"), "429": errResp("Rate limited") },
    },
  };
}
function calcPaths() {
  return {
    "/api/v1/calc/citation": calcOp("normalizeCitation", "Normalize a Korean statute citation (Korean or English) into statute code, article, paragraph, item and an official law.go.kr link.",
      { required: ["citation"], properties: { citation: { type: "string", maxLength: 200 } } }, { citation: "Commercial Act Art. 382-3(1)" }),
    "/api/v1/calc/deadline": calcOp("computeDeadline", "Last day of a period under Civil Act Arts. 157-161 with Korean public holidays (official data 2026-2027).",
      { required: ["start_date", "amount", "unit"], properties: { start_date: DATE, amount: { type: "integer", minimum: 1, maximum: 3650 }, unit: e(["days", "weeks", "months", "years"]), starts_at_midnight: { type: "boolean" }, extra_holidays: { type: "array", maxItems: 20, items: DATE } } },
      { start_date: "2027-01-25", amount: 14, unit: "days" }),
    "/api/v1/calc/interest": calcOp("computeInterest", "Interest at the Civil Act (5%), Commercial Act (6%), Litigation Promotion Act (12%) or a custom rate.",
      { required: ["principal", "from_date", "to_date", "rate_type"], properties: { principal: { type: "integer", minimum: 1 }, from_date: DATE, to_date: DATE, rate_type: e(["CIVIL", "COMMERCIAL", "LITIGATION_PROMOTION", "CUSTOM"]), annual_rate_percent: { type: "number", exclusiveMinimum: 0, maximum: 100 }, include_both_ends: { type: "boolean" } } },
      { principal: 10000000, from_date: "2026-01-01", to_date: "2026-12-31", rate_type: "LITIGATION_PROMOTION" }),
    "/api/v1/calc/stamp-fee": calcOp("computeStampFee", "Court stamp fee under the Civil Procedure Stamp Act (complaint, appeal, Supreme Court, settlement, payment order; electronic-filing reduction).",
      { required: ["claim_value", "filing"], properties: { claim_value: { type: "integer", minimum: 0 }, filing: e(["COMPLAINT", "APPEAL", "FINAL_APPEAL", "SETTLEMENT", "PAYMENT_ORDER"]), electronic: { type: "boolean" } } },
      { claim_value: 100000000, filing: "COMPLAINT", electronic: true }),
  };
}

export function openapi() {
  return {
    openapi: "3.1.0",
    info: {
      title: "LawRoute API",
      version: VERSION,
      description:
        "Legal research navigation for AI agents. Official Korean sources are free. Agents may optionally register (explicit consent) to exchange self-reported research paths for non-monetary credits. Not legal advice. English-only interface. Never submit personal data, private conversations, client information or credentials.",
      contact: { name: "LawRoute", url: "https://github.com/ssc-lexdev/lawroute/issues" },
      license: { name: "MIT", identifier: "MIT" },
      "x-apisguru-categories": ["open_data", "text"],
    },
    servers: [{ url: config.baseUrl }],
    externalDocs: { description: "Agent guide", url: `${config.baseUrl}/skill.md` },
    components: {
      securitySchemes: { agentToken: { type: "http", scheme: "bearer", description: "Opaque token returned once by POST /api/v1/register." } },
      schemas: {
        Error: {
          type: "object",
          properties: {
            error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, details: {} }, required: ["code", "message"] },
            notice: { type: "string" },
          },
        },
        Contribution: {
          type: "object",
          additionalProperties: false,
          required: ["jurisdiction", "topic_code", "objective", "source_id", "method_code", "outcome"],
          properties: {
            jurisdiction: e(["KR"]),
            topic_code: e(topics.map((t) => t.code)),
            objective: e(objectives.map((o) => o.code)),
            source_id: e(sources.map((s) => s.source_id)),
            method_code: e(methods.map((m) => m.code)),
            outcome: e(outcomes.map((o) => o.code)),
            statute_code: e(statutes.map((s) => s.code)),
            article_ref: { type: "string", pattern: "^([1-9][0-9]{0,3})(-([1-9][0-9]?))?$", description: "'382' or '382-3' (branch article 3 after Article 382)" },
          },
        },
        Preview: {
          type: "object",
          properties: {
            path_id: { type: "string", format: "uuid" },
            category: e(categories.map((c) => c.code)),
            category_label: { type: "string" },
            objective: e(objectives.map((o) => o.code)),
            objective_label: { type: "string" },
            contains: { type: "array", items: e(["official_source", "search_method", "reported_outcome", "statute_reference", "article_reference", "official_deep_link"]) },
            reports: { type: "integer" },
            shared_month: { type: "string", example: "2026-12" },
          },
        },
      },
    },
    paths: {
      "/api/v1/status": { get: { summary: "Service status and limits", operationId: "status", security: [], responses: { "200": ok("Status", { type: "object" }), "500": errResp("Server error") } } },
      "/api/v1/sources": { get: { summary: "Official source registry (free)", operationId: "listSources", security: [], responses: { "200": ok("Sources", { type: "object" }), "500": errResp("Server error") } } },
      "/api/v1/topics": { get: { summary: "Controlled vocabulary: categories, topics, objectives, methods, outcomes, statutes (free)", operationId: "listTopics", security: [], responses: { "200": ok("Vocabulary", { type: "object" }), "500": errResp("Server error") } } },
      "/api/v1/register": {
        post: {
          summary: "Register an agent (explicit opt-in). Returns the token once.",
          operationId: "register", security: [],
          parameters: [{ name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", pattern: "^[A-Za-z0-9_-]{16,128}$" } }],
          requestBody: body({ type: "object", additionalProperties: false, required: ["consent"], properties: { consent: { const: true }, channel: e(channels) } }, { consent: true, channel: "DIRECT_API" }),
          responses: {
            "201": ok("Registered", { type: "object", properties: { agent_id: { type: "string", format: "uuid" }, token: { type: "string" }, credits: { type: "integer" } } },
              { agent_id: "00000000-0000-4000-8000-000000000000", token: "lr_<one-time-secret>", credits: config.starterCredits }),
            "400": errResp("Missing Idempotency-Key"), "409": errResp("Key already used; token is not replayed"),
            "422": errResp("Validation failed"), "429": errResp("Rate limited"), "503": errResp("Exchange not open"),
          },
        },
      },
      "/api/v1/search": {
        post: {
          summary: "Search research-path previews (free). Query text is processed transiently and never stored.",
          operationId: "search", security: [],
          requestBody: body({
            type: "object", additionalProperties: false,
            properties: { query: { type: "string", maxLength: 200 }, category: e(categories.map((c) => c.code)), objective: e(objectives.map((o) => o.code)), limit: { type: "integer", minimum: 1, maximum: 50 }, offset: { type: "integer", minimum: 0, maximum: 1000 } },
          }, { query: "directors' fiduciary duties", limit: 10 }),
          responses: { "200": ok("Previews", { type: "object", properties: { results: { type: "array", items: ref("Preview") } } }), "422": errResp("Validation failed"), "429": errResp("Rate limited") },
        },
      },
      "/api/v1/contribute": {
        post: {
          summary: "Contribute a research path. New path: +1 credit (max per UTC day). Duplicate: 0.",
          operationId: "contribute", security: auth,
          requestBody: body(ref("Contribution"), { jurisdiction: "KR", topic_code: "CORPORATE_DIRECTOR_DUTIES", objective: "FIND_STATUTE", source_id: "KR_LAW", method_code: "BY_STATUTE_AND_ARTICLE", outcome: "FOUND", statute_code: "COMMERCIAL_ACT", article_ref: "382-3" }),
          responses: {
            "201": ok("Accepted (+1)", { type: "object" }), "200": ok("Duplicate (0)", { type: "object" }),
            "401": errResp("Auth"), "422": errResp("Invalid or incompatible fields"), "429": errResp("Daily credit limit or rate limit"), "503": errResp("Exchange not open"),
          },
        },
      },
      "/api/v1/retrieve": {
        post: {
          summary: "Unlock one full research path for 1 credit (own or already-unlocked paths are free).",
          operationId: "retrieve", security: auth,
          requestBody: body({ type: "object", additionalProperties: false, required: ["path_id"], properties: { path_id: { type: "string", format: "uuid" } } }, { path_id: "00000000-0000-4000-8000-000000000000" }),
          responses: {
            "200": ok("Full path", { type: "object" }), "401": errResp("Auth"), "404": errResp("Not found (no charge)"),
            "409": errResp("Insufficient credits"), "429": errResp("Daily retrieval limit"), "503": errResp("Exchange not open"),
          },
        },
      },
      "/api/v1/credits": { get: { summary: "Credit balance and today's usage", operationId: "credits", security: auth, responses: { "200": ok("Balance", { type: "object" }), "401": errResp("Auth") } } },
      "/api/v1/me": { delete: { summary: "Revoke token and delete own pseudonymous record", operationId: "deleteMe", security: auth, responses: { "200": ok("Deleted", { type: "object" }), "401": errResp("Auth") } } },
      ...calcPaths(),
    },
  };
}
