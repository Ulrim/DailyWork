import { describe, expect, it } from "vitest";
import { chunk, fetchAll, fetchByIds } from "@/lib/paging";
import { aggregateReports, NO_PROCESS, type AggItem, type AggReport } from "@/components/outputs/aggregate";

const report = (id: string, author: string, date: string, patch: Partial<AggReport> = {}): AggReport => ({
  id, author_id: author, author_name: author, company: "컬리버", work_date: date, work_minutes: 480,
  notes: null, support_request: null, next_day_plan: null, ...patch,
});
const item = (report_id: string, patch: Partial<AggItem> = {}): AggItem => ({
  report_id, process_id: "p1", content: "작업", result: null, quantity: null, unit: null, status: "in_progress", ...patch,
});
const processes = [
  { id: "p1", name: "온실 골조", sort_order: 2 },
  { id: "p2", name: "기초공사", sort_order: 1 },
];

describe("보고서 자동 취합", () => {
  const result = aggregateReports({
    from: "2026-11-16",
    to: "2026-11-22",
    processes,
    reports: [
      report("r1", "박작업", "2026-11-16", { notes: "자재 지연" }),
      report("r2", "이시공", "2026-11-16", { work_minutes: 510 }),
      report("r3", "박작업", "2026-11-18", { support_request: "크레인 필요", next_day_plan: "기둥 검측" }),
      report("r4", "박작업", "2026-11-23"), // 기간 밖
    ],
    items: [
      item("r1", { quantity: 8, unit: "본" }),
      item("r2", { quantity: "4", unit: "본" }),
      item("r2", { process_id: "p2", quantity: 10, unit: "m", status: "delayed", content: "거푸집 해체" }),
      item("r3", { quantity: 3, unit: null }),
      item("r3", { process_id: null, content: "현장 정리" }),
      item("r4", { quantity: 100, unit: "본" }),
    ],
  });

  it("기간 안의 작업일보만 집계한다", () => {
    expect(result.personDays).toBe(3);
    expect(result.workDays).toBe(2);
    expect(result.totalMinutes).toBe(480 + 510 + 480);
  });

  it("일자별 인원·시간은 기간의 모든 날짜를 포함한다", () => {
    expect(result.daily).toHaveLength(7);
    expect(result.daily[0]).toEqual({ date: "2026-11-16", workers: 2, minutes: 990 });
    expect(result.daily[1]).toEqual({ date: "2026-11-17", workers: 0, minutes: 0 });
  });

  it("작업자별 근무일수와 시간을 합산한다", () => {
    const park = result.byWorker.find((w) => w.author_name === "박작업");
    expect(park).toMatchObject({ days: 2, minutes: 960 });
  });

  it("공정 순서대로 묶고, 단위가 있는 수량만 단위별로 합산한다", () => {
    expect(result.byProcess.map((p) => p.process_name)).toEqual(["기초공사", "온실 골조", NO_PROCESS]);
    const frame = result.byProcess.find((p) => p.process_id === "p1")!;
    expect(frame.rows).toHaveLength(3);
    expect(frame.totals).toEqual([{ unit: "본", quantity: 12 }]);
  });

  it("특이사항·지원 요청·지연 작업을 모은다", () => {
    expect(JSON.stringify(result)).toContain("자재 지연");
    expect(JSON.stringify(result)).toContain("크레인 필요");
    expect(JSON.stringify(result)).toContain("거푸집 해체");
    expect(JSON.stringify(result)).not.toContain('"quantity":100');
  });

  it("작업일보가 없으면 0으로 집계한다", () => {
    const empty = aggregateReports({ from: "2026-11-16", to: "2026-11-16", processes, reports: [], items: [] });
    expect(empty).toMatchObject({ personDays: 0, workDays: 0, totalMinutes: 0, byProcess: [], byWorker: [] });
  });
});

describe("나눠 읽기 (Data API 1,000행 제한)", () => {
  /** 정렬된 total 행을 가진 테이블처럼 동작하고, 요청 범위를 기록한다 */
  const table = (total: number, serverCap = Infinity) => {
    const calls: [number, number][] = [];
    const page = async (from: number, to: number) => {
      calls.push([from, to]);
      const end = Math.min(to + 1, total, from + serverCap);
      return { data: Array.from({ length: Math.max(0, end - from) }, (_, i) => from + i), error: null };
    };
    return { calls, page };
  };

  it("한 쪽보다 적으면 한 번만 조회한다", async () => {
    const t = table(3);
    const result = await fetchAll(t.page, { pageSize: 10 });
    expect(result).toEqual({ data: [0, 1, 2], error: null, truncated: false });
    expect(t.calls).toEqual([[0, 9]]);
  });

  it("쪽 크기를 넘는 행을 빠짐없이, 겹치지 않게 모두 읽는다", async () => {
    const t = table(2500);
    const result = await fetchAll(t.page);
    expect(result.data).toHaveLength(2500);
    expect(new Set(result.data).size).toBe(2500);
    expect(result.data[2499]).toBe(2499);
    expect(result.truncated).toBe(false);
    expect(t.calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("행 수가 쪽 크기의 배수이면 빈 쪽을 한 번 더 확인하고 끝낸다", async () => {
    const t = table(20);
    const result = await fetchAll(t.page, { pageSize: 10 });
    expect(result.data).toHaveLength(20);
    expect(result.truncated).toBe(false);
    expect(t.calls).toHaveLength(3);
  });

  it("상한에 걸리면 잘렸음을 알린다", async () => {
    const result = await fetchAll(table(100).page, { pageSize: 10, maxRows: 30 });
    expect(result.data).toHaveLength(30);
    expect(result.truncated).toBe(true);
  });

  it("중간에 실패하면 오류와 그때까지 읽은 행을 돌려준다", async () => {
    let n = 0;
    const result = await fetchAll<number>(
      async (from) => (n++ === 0 ? { data: [from, from + 1], error: null } : { data: null, error: { message: "timeout", code: "57014" } }),
      { pageSize: 2 },
    );
    expect(result.data).toEqual([0, 1]);
    expect(result.error?.code).toBe("57014");
  });

  it("끝을 지난 범위 오류(PGRST103)는 첫 쪽이 아니면 끝으로 본다", async () => {
    const rangeError = { code: "PGRST103", message: "Requested range not satisfiable" };
    const later = await fetchAll<number>(async (from) => (from === 0 ? { data: [0, 1], error: null } : { data: null, error: rangeError }), { pageSize: 2 });
    expect(later).toEqual({ data: [0, 1], error: null, truncated: false });
    const first = await fetchAll<number>(async () => ({ data: null, error: rangeError }), { pageSize: 2 });
    expect(first.error?.code).toBe("PGRST103");
  });

  it("식별자를 묶음으로 나누고, 중복 식별자는 한 번만 조회한다", async () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2)).toEqual([]);
    const seen: string[][] = [];
    const result = await fetchByIds(
      ["a", "b", "a", "c"],
      async (ids) => {
        seen.push(ids);
        return { data: ids.map((id) => ({ id })), error: null };
      },
      { chunkSize: 2 },
    );
    expect(seen).toEqual([["a", "b"], ["c"]]);
    expect(result.data.map((r) => r.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("식별자가 없으면 조회하지 않는다", async () => {
    let called = false;
    const result = await fetchByIds([], async () => {
      called = true;
      return { data: [], error: null };
    });
    expect(called).toBe(false);
    expect(result).toEqual({ data: [], error: null, truncated: false });
  });
});
