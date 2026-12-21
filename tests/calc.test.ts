// Calculator tests. Expected values were worked out by hand from the statutes in force on
// 2026-12-18 (Civil Act Arts. 157-161, Civil Procedure Stamp Act Arts. 2-3, 7, 16, statutory
// rates) and the official 2026/2027 almanac holiday tables (Official Gazette).
import { beforeAll, describe, expect, it } from "vitest";
import { freshDb, req } from "./helpers";
import { computeDeadline, computeInterest, computeStampFee, normalizeCitation } from "@/lib/calc";
import holidays from "@/data/kr_public_holidays.json";
import { POST as calcRoute } from "@/app/api/v1/calc/[tool]/route";

const err = (fn: () => unknown) => {
  try { fn(); } catch (e) { return (e as { code: string }).code; }
  return null;
};

describe("basis date", () => {
  it("every calculator states the 2026-12-18 basis", () => {
    for (const r of [
      normalizeCitation({ citation: "상법 제382조" }),
      computeDeadline({ start_date: "2027-01-22", amount: 14, unit: "days" }),
      computeInterest({ principal: 1000, from_date: "2026-01-01", to_date: "2026-01-31", rate_type: "CIVIL" }),
      computeStampFee({ claim_value: 1000000, filing: "COMPLAINT" }),
    ]) expect(r.basis_date).toBe("2026-12-18");
  });
});

describe("holiday data", () => {
  it("has the 2027 official substitute holidays and the 2026 amendment", () => {
    const d = new Set(holidays.holidays.map((h) => h.date));
    for (const x of ["2027-02-09", "2027-05-01", "2027-05-03", "2027-07-17", "2027-07-19", "2027-08-16", "2027-10-04", "2027-10-11", "2027-12-27", "2026-07-17", "2026-06-03"])
      expect(d.has(x)).toBe(true);
    expect(d.has("2026-05-01")).toBe(false); // Labor Day became a holiday from 2026-05-11
    expect(d.has("2026-09-28")).toBe(false); // Chuseok on Saturday: no substitute (Art. 3(1)(2))
  });
});

describe("compute_deadline", () => {
  const last = (b: object) => computeDeadline(b).last_day;
  it("days: first day excluded, no extension", () => {
    expect(last({ start_date: "2027-01-22", amount: 14, unit: "days" })).toBe("2027-02-05");
  });
  it("extends past Seollal and its substitute holiday", () => {
    const r = computeDeadline({ start_date: "2027-01-25", amount: 14, unit: "days" });
    expect(r.nominal_last_day).toBe("2027-02-08");
    expect(r.last_day).toBe("2027-02-10");
    expect(r.extensions.map((e) => e.date)).toEqual(["2027-02-08", "2027-02-09"]);
  });
  it("months: Art. 160(3) end of month, then Saturday + holidays", () => {
    const r = computeDeadline({ start_date: "2026-01-30", amount: 1, unit: "months" });
    expect(r.nominal_last_day).toBe("2026-02-28");
    expect(r.last_day).toBe("2026-03-03");
  });
  it("months: ordinary corresponding day", () => {
    expect(last({ start_date: "2027-01-15", amount: 1, unit: "months" })).toBe("2027-02-15");
  });
  it("weeks: lands on the Constitution Day substitute holiday", () => {
    expect(last({ start_date: "2027-07-05", amount: 2, unit: "weeks" })).toBe("2027-07-20");
  });
  it("Labor Day 2026 (before the amendment) is a working day; 2027 is a holiday", () => {
    expect(last({ start_date: "2026-04-21", amount: 10, unit: "days" })).toBe("2026-05-01");
    expect(last({ start_date: "2027-04-21", amount: 10, unit: "days" })).toBe("2027-05-04");
  });
  it("starts at midnight: first day counted", () => {
    expect(last({ start_date: "2027-03-02", amount: 10, unit: "days", starts_at_midnight: true })).toBe("2027-03-11");
  });
  it("caller-supplied extra holiday", () => {
    expect(last({ start_date: "2027-03-01", amount: 10, unit: "days", extra_holidays: ["2027-03-11"] })).toBe("2027-03-12");
  });
  it("refuses dates outside holiday coverage and bad input", () => {
    expect(err(() => computeDeadline({ start_date: "2027-12-31", amount: 1, unit: "years" }))).toBe("OUT_OF_COVERAGE");
    expect(err(() => computeDeadline({ start_date: "2027-02-30", amount: 1, unit: "days" }))).toBe("VALIDATION_FAILED");
    expect(err(() => computeDeadline({ start_date: "2027-01-01", amount: 11, unit: "years" }))).toBe("VALIDATION_FAILED");
  });
});

describe("compute_interest", () => {
  it("12% for one non-leap year, both ends counted", () => {
    const r = computeInterest({ principal: 10_000_000, from_date: "2026-01-01", to_date: "2026-12-31", rate_type: "LITIGATION_PROMOTION" });
    expect(r.days).toBe(365);
    expect(r.interest.fixed_365.won).toBe(1_200_000);
    expect(r.interest.actual_actual.won).toBe(1_200_000);
  });
  it("leap year: fixed 365 vs actual/actual", () => {
    const r = computeInterest({ principal: 10_000_000, from_date: "2027-07-01", to_date: "2028-06-30", rate_type: "CIVIL" });
    expect(r.days).toBe(366);
    expect(r.interest.fixed_365.won).toBe(501_369);
    // 2027: 184 days /365, 2028: 182 days /366
    expect(r.interest.actual_actual.won).toBe(Math.floor(500_000 * (184 / 365 + 182 / 366)));
  });
  it("commercial 6%, end date excluded", () => {
    const r = computeInterest({ principal: 3_650_000, from_date: "2026-03-01", to_date: "2026-03-11", rate_type: "COMMERCIAL", include_both_ends: false });
    expect(r.days).toBe(10);
    expect(r.interest.fixed_365.won).toBe(6_000);
  });
  it("validates", () => {
    expect(err(() => computeInterest({ principal: 1, from_date: "2026-01-02", to_date: "2026-01-01", rate_type: "CIVIL" }))).toBe("VALIDATION_FAILED");
    expect(err(() => computeInterest({ principal: 1, from_date: "2019-01-01", to_date: "2020-01-01", rate_type: "LITIGATION_PROMOTION" }))).toBe("OUT_OF_COVERAGE");
    expect(err(() => computeInterest({ principal: 1, from_date: "2026-01-01", to_date: "2026-02-01", rate_type: "CUSTOM" }))).toBe("VALIDATION_FAILED");
    expect(computeInterest({ principal: 1_000_000, from_date: "2026-01-01", to_date: "2026-12-31", rate_type: "CUSTOM", annual_rate_percent: 20 }).interest.fixed_365.won).toBe(200_000);
  });
});

describe("compute_stamp_fee", () => {
  const fee = (claim_value: number, filing = "COMPLAINT", electronic = false) => computeStampFee({ claim_value, filing, electronic }).stamp_fee;
  it("Art. 2(1) tiers and Art. 2(2) rounding", () => {
    expect(fee(100_000)).toBe(1_000); // 500 -> minimum 1,000
    expect(fee(1_234_567)).toBe(6_100); // 6,172.835 -> 6,100
    expect(fee(9_999_999)).toBe(49_900);
    expect(fee(10_000_000)).toBe(50_000);
    expect(fee(50_000_000)).toBe(230_000);
    expect(fee(100_000_000)).toBe(455_000);
    expect(fee(2_000_000_000)).toBe(7_555_000);
  });
  it("appeal 1.5x, Supreme Court 2x, electronic 9/10", () => {
    expect(fee(100_000_000, "APPEAL")).toBe(682_500);
    expect(fee(100_000_000, "FINAL_APPEAL")).toBe(910_000);
    expect(fee(100_000_000, "COMPLAINT", true)).toBe(409_500);
  });
  it("payment order 1/10 and settlement 1/5 with Art. 7(4) rounding", () => {
    expect(fee(100_000_000, "PAYMENT_ORDER")).toBe(45_500);
    expect(fee(100_000_000, "PAYMENT_ORDER", true)).toBe(40_900);
    expect(fee(1_000_000, "SETTLEMENT")).toBe(1_000);
  });
});

describe("normalize_citation", () => {
  it("Korean citation with paragraph", () => {
    const r = normalizeCitation({ citation: "상법 제382조의3 제1항" }) as any;
    expect(r.statute.code).toBe("COMMERCIAL_ACT");
    expect(r.article_ref).toBe("382-3");
    expect(r.paragraph).toBe(1);
    expect(r.citation.korean).toBe("상법 제382조의3 제1항");
    expect(r.citation.english).toBe("Commercial Act, Article 382-3(1)");
    expect(decodeURI(r.official_url)).toBe("https://www.law.go.kr/법령/상법/제382조의3");
  });
  it("English citation", () => {
    const r = normalizeCitation({ citation: "Commercial Act Art. 382-3(1)" }) as any;
    expect([r.statute.code, r.article_ref, r.paragraph]).toEqual(["COMMERCIAL_ACT", "382-3", 1]);
  });
  it("aliases, items and longest-name matching", () => {
    const a = normalizeCitation({ citation: "개인정보보호법 제28조의8 제1항 제2호" }) as any;
    expect([a.statute.code, a.article_ref, a.paragraph, a.item]).toEqual(["PIPA", "28-8", 1, 2]);
    expect(a.citation.korean).toBe("개인정보 보호법 제28조의8 제1항 제2호");
    expect((normalizeCitation({ citation: "민사소송법 제26조" }) as any).statute.code).toBe("CIVIL_PROCEDURE_ACT");
    expect((normalizeCitation({ citation: "상법제54조" }) as any).statute.code).toBe("COMMERCIAL_ACT");
    // 헌법재판소법 is not the Constitution
    expect((normalizeCitation({ citation: "헌법재판소법 제68조" }) as any).statute).toBeNull();
  });
  it("unrecognized input", () => {
    expect((normalizeCitation({ citation: "hello world" }) as any).recognized).toBe(false);
    expect(err(() => normalizeCitation({ citation: "" }))).toBe("VALIDATION_FAILED");
  });

  it("names the invalid field in validation errors", () => {
    const details = (fn: () => unknown) => {
      try { fn(); } catch (e: any) { return e.details; }
      throw new Error("expected an error");
    };
    expect(details(() => normalizeCitation({}))).toContainEqual({ field: "citation", code: "invalid_value" });
    expect(details(() => computeDeadline({ start_date: "2027-01-25", amount: 0, unit: "days" })))
      .toContainEqual({ field: "amount", code: "too_small" });
    expect(details(() => computeInterest({ principal: 1, from_date: "x", to_date: "2026-01-01", rate_type: "CIVIL" }))
      .some((d: any) => d.field === "from_date")).toBe(true);
  });
});

describe("REST /api/v1/calc/*", () => {
  beforeAll(async () => { await freshDb(); });
  it("routes and rejects unknown calculators", async () => {
    const ok = await calcRoute(req("POST", "/api/v1/calc/stamp-fee", { body: { claim_value: 100000000, filing: "COMPLAINT" } }));
    expect(ok.status).toBe(200);
    const j = await ok.json();
    expect(j.stamp_fee).toBe(455000);
    expect(j.notice).toMatch(/not legal advice/);
    const bad = await calcRoute(req("POST", "/api/v1/calc/nope", { body: {} }));
    expect(bad.status).toBe(404);
    const inv = await calcRoute(req("POST", "/api/v1/calc/deadline", { body: { start_date: "x", amount: 1, unit: "days", secret: "CLIENT_X" } }));
    expect(inv.status).toBe(422);
    expect(await inv.text()).not.toContain("CLIENT_X");
  });
});
