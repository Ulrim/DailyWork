import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  approvedReport,
  asUser,
  createFixture,
  createReport,
  pool,
  requestChange,
  review,
  reviewChange,
  revokeApproval,
  sql,
  submit,
  type Fixture,
} from "./helpers";

// 승인·승인 취소가 공정 실적률과 업무 진행상태에 미치는 효과는 "기록에서 산출"되고 "되돌릴 수 있어야" 한다.
let f: Fixture;
beforeEach(async () => {
  f = await createFixture();
});
afterAll(() => pool.end());

const proc = async (id: string) =>
  (
    await sql(
      "select progress::float, actual_start::text, actual_end::text from processes where id = $1",
      [id],
    )
  )[0];
const logs = (id: string) =>
  sql(
    `select log_date::text, progress::float, source_report_id from process_progress_logs
     where process_id = $1 order by log_date, progress`,
    [id],
  );
const task = async (id: string) => (await sql("select status, progress, completed_at from tasks where id = $1", [id]))[0];
const progressAt = async (id: string, date: string) =>
  (await sql("select process_progress_at($1, $2)::float as v", [id, date]))[0].v;

describe("공정 실적률: 승인 순서와 무관하게 기록에서 산출한다", () => {
  it("이후 작업일이 먼저 승인돼도 이전 작업일의 기록이 남고 과거 일자 공정률이 맞게 나온다", async () => {
    await approvedReport(f, f.worker, "2026-08-24", { process_id: f.processA1, process_progress: 80 });
    await sql(
      "insert into consolidated_reports (project_id, report_date, snapshot) values ($1, '2026-08-23', '{}')",
      [f.projectA],
    );
    const older = await approvedReport(f, f.worker2, "2026-08-23", { process_id: f.processA1, process_progress: 40 });

    expect(await proc(f.processA1)).toMatchObject({ progress: 80, actual_start: "2026-08-23" });
    expect(await logs(f.processA1)).toMatchObject([
      { log_date: "2026-08-23", progress: 40, source_report_id: older },
      { log_date: "2026-08-24", progress: 80 },
    ]);
    expect(await progressAt(f.processA1, "2026-08-22")).toBe(0);
    expect(await progressAt(f.processA1, "2026-08-23")).toBe(40);
    expect(await progressAt(f.processA1, "2026-08-24")).toBe(80);

    // 2026-08-23 통합 작업일보의 공정률도 그 날짜 기준 실적(가중치 30 × 40%)으로 취합된다
    const [row] = await sql(
      "select snapshot from consolidated_reports where project_id = $1 and report_date = '2026-08-23'",
      [f.projectA],
    );
    expect(row.snapshot.progress.actual).toBe(12);
  });

  it("이전 작업일을 나중에 승인하면 그 사이 날짜의 통합 작업일보 공정률도 갱신된다", async () => {
    await approvedReport(f, f.worker, "2026-08-10", { process_id: f.processA1, process_progress: 20 });
    await approvedReport(f, f.worker, "2026-08-12", { process_id: null, content: "기타" });
    const before = await sql(
      "select snapshot from consolidated_reports where project_id = $1 and report_date = '2026-08-12'",
      [f.projectA],
    );
    expect(before[0].snapshot.progress.actual).toBe(6);
    // 확정된 날짜는 건드리지 않는다
    await approvedReport(f, f.worker, "2026-08-13", { process_id: null, content: "기타" });
    await asUser(f.manager, (q) =>
      q("select save_consolidated_report($1, '2026-08-13', null, null, true)", [f.projectA]),
    );

    await approvedReport(f, f.worker2, "2026-08-11", { process_id: f.processA1, process_progress: 50 });
    const rows = await sql(
      `select report_date::text, (snapshot -> 'progress' ->> 'actual')::float as actual, snapshot ->> 'worker_count' as n
       from consolidated_reports where project_id = $1 order by report_date`,
      [f.projectA],
    );
    expect(rows).toEqual([
      { report_date: "2026-08-10", actual: 6, n: "1" },
      { report_date: "2026-08-11", actual: 15, n: "1" },
      { report_date: "2026-08-12", actual: 15, n: "1" },
      { report_date: "2026-08-13", actual: 6, n: "1" },
    ]);
  });

  it("같은 공정·같은 작업일의 두 번째 승인이 실적률을 낮추지 않는다 (승인 순서 무관)", async () => {
    await approvedReport(f, f.worker, "2026-08-24", { process_id: f.processA1, process_progress: 80 });
    await approvedReport(f, f.worker2, "2026-08-24", { process_id: f.processA1, process_progress: 55 });
    expect((await proc(f.processA1)).progress).toBe(80);
    expect(await logs(f.processA1)).toHaveLength(2);

    await approvedReport(f, f.worker2, "2026-08-25", { process_id: f.processA2, process_progress: 30 });
    await approvedReport(f, f.worker, "2026-08-25", { process_id: f.processA2, process_progress: 65 });
    expect((await proc(f.processA2)).progress).toBe(65);
  });

  it("같은 공정의 작업일보를 동시에 승인해도 높은 값이 남는다", async () => {
    for (let round = 0; round < 5; round += 1) {
      const date = `2026-07-${String(10 + round).padStart(2, "0")}`;
      const high = await createReport(f, f.worker, date, { process_id: f.processA1, process_progress: 60 + round });
      const low = await createReport(f, f.worker2, date, { process_id: f.processA1, process_progress: 20 + round });
      await submit(f.worker, high);
      await submit(f.worker2, low);
      await Promise.all([review(f.manager, high, "approved"), review(f.ceo, low, "approved")]);
      expect((await proc(f.processA1)).progress).toBe(60 + round);
    }
    expect(await logs(f.processA1)).toHaveLength(10);
  });

  it("한 작업일보의 여러 작업내역이 같은 공정을 다루면 기록은 1건(가장 높은 값)만 남는다", async () => {
    const id = await createReport(f, f.worker, "2026-08-24", { process_id: f.processA1, process_progress: 30 });
    await asUser(f.worker, (q) =>
      q(
        "insert into report_items (report_id, project_id, process_id, content, process_progress, sort_order) values ($1, $2, $3, '오후 작업', 35, 1)",
        [id, f.projectA, f.processA1],
      ),
    );
    await submit(f.worker, id);
    await review(f.manager, id, "approved");
    expect(await logs(f.processA1)).toMatchObject([{ log_date: "2026-08-24", progress: 35, source_report_id: id }]);
    expect((await proc(f.processA1)).progress).toBe(35);
  });

  it("관리자의 직접 입력은 기록으로 남고, 이후에 승인되는 과거 작업일보가 덮어쓰지 않는다", async () => {
    await approvedReport(f, f.worker, "2026-08-24", { process_id: f.processA1, process_progress: 80 });
    await asUser(f.manager, (q) => q("update processes set progress = 60 where id = $1", [f.processA1]));
    const manual = (await logs(f.processA1)).filter((l) => l.source_report_id === null);
    expect(manual).toHaveLength(1);
    expect(manual[0].progress).toBe(60);

    await approvedReport(f, f.worker2, "2026-08-25", { process_id: f.processA1, process_progress: 90 });
    expect((await proc(f.processA1)).progress).toBe(60);
    // 승인 반영(재산출)은 직접 입력 기록을 새로 만들지 않는다
    expect((await logs(f.processA1)).filter((l) => l.source_report_id === null)).toHaveLength(1);
    expect(await progressAt(f.processA1, "2026-08-25")).toBe(90);
  });

  it("같은 날의 직접 입력은 먼저 승인된 작업일보 값보다 우선하고, 여러 번 고치면 마지막 값이 남는다", async () => {
    const [{ today }] = await sql("select kst_today()::text as today");
    await approvedReport(f, f.worker, today, { process_id: f.processA1, process_progress: 80 });
    await asUser(f.manager, (q) => q("update processes set progress = 50 where id = $1", [f.processA1]));
    await asUser(f.manager, (q) => q("update processes set progress = 45 where id = $1", [f.processA1]));
    expect((await proc(f.processA1)).progress).toBe(45);
  });

  it("직접 입력한 뒤 같은 날 승인된 작업일보는 직접 입력보다 새 정보로 반영된다", async () => {
    const [{ today }] = await sql("select kst_today()::text as today");
    await asUser(f.manager, (q) => q("update processes set progress = 40 where id = $1", [f.processA2]));
    await approvedReport(f, f.worker, today, { process_id: f.processA2, process_progress: 55 });
    expect((await proc(f.processA2)).progress).toBe(55);
    // 그 뒤 관리자가 다시 고치면 직접 입력이 우선한다
    await asUser(f.manager, (q) => q("update processes set progress = 50 where id = $1", [f.processA2]));
    expect((await proc(f.processA2)).progress).toBe(50);
  });

  it("실적률이 100%에 이르면 실제 종료일이 정해지고, 승인이 취소되면 비워진다", async () => {
    await approvedReport(f, f.worker, "2026-08-20", { process_id: f.processA1, process_progress: 70 });
    const done = await approvedReport(f, f.worker, "2026-08-24", { process_id: f.processA1, process_progress: 100 });
    expect(await proc(f.processA1)).toEqual({ progress: 100, actual_start: "2026-08-20", actual_end: "2026-08-24" });
    await revokeApproval(f, f.worker, done);
    expect(await proc(f.processA1)).toEqual({ progress: 70, actual_start: "2026-08-20", actual_end: null });
  });
});

describe("수정 요청 승인(승인 취소)은 공정·업무 반영을 되돌린다", () => {
  it("유일한 승인 일보가 취소되면 공정은 착수 전 상태로 돌아가고, 고쳐서 재승인하면 새 값이 반영된다", async () => {
    const id = await approvedReport(f, f.worker2, "2026-08-24", { process_id: f.processA1, process_progress: 55 });
    expect(await proc(f.processA1)).toMatchObject({ progress: 55, actual_start: "2026-08-24" });

    await revokeApproval(f, f.worker2, id);
    expect(await proc(f.processA1)).toEqual({ progress: 0, actual_start: null, actual_end: null });
    expect(await logs(f.processA1)).toHaveLength(0);

    // 작업일을 앞당기고 실적률을 낮춰 다시 제출 → 재승인
    await asUser(f.worker2, async (q) => {
      await q("update daily_reports set work_date = '2026-08-22' where id = $1", [id]);
      await q("update report_items set process_progress = 45 where report_id = $1", [id]);
    });
    await submit(f.worker2, id);
    await review(f.manager, id, "approved");
    expect(await proc(f.processA1)).toMatchObject({ progress: 45, actual_start: "2026-08-22" });
    expect(await logs(f.processA1)).toMatchObject([{ log_date: "2026-08-22", progress: 45, source_report_id: id }]);
  });

  it("다른 승인 일보가 남아 있으면 그 기록 기준으로 되돌아간다", async () => {
    await approvedReport(f, f.worker, "2026-08-20", { process_id: f.processA1, process_progress: 30 });
    const wrong = await approvedReport(f, f.worker2, "2026-08-24", { process_id: f.processA1, process_progress: 95 });
    expect((await proc(f.processA1)).progress).toBe(95);
    await revokeApproval(f, f.worker2, wrong);
    expect(await proc(f.processA1)).toMatchObject({ progress: 30, actual_start: "2026-08-20" });
    expect(await progressAt(f.processA1, "2026-08-24")).toBe(30);
  });

  it("재제출 때 공정을 바꾸거나 실적률을 지우면 이전 공정에 값이 남지 않는다", async () => {
    const id = await approvedReport(f, f.worker, "2026-08-24", { process_id: f.processA1, process_progress: 55 });
    await revokeApproval(f, f.worker, id);
    await asUser(f.worker, (q) =>
      q("update report_items set process_id = $2, process_progress = 10 where report_id = $1", [id, f.processA2]),
    );
    await submit(f.worker, id);
    await review(f.manager, id, "approved");
    expect((await proc(f.processA1)).progress).toBe(0);
    expect(await proc(f.processA2)).toMatchObject({ progress: 10, actual_start: "2026-08-24" });
  });

  it("수정 요청을 반려하면 아무것도 되돌리지 않는다", async () => {
    const id = await approvedReport(f, f.worker, "2026-08-24", {
      process_id: f.processA1,
      process_progress: 55,
      task_id: f.taskWorker,
      task_progress: 60,
    });
    await reviewChange(f.manager, await requestChange(f.worker, id), false, "변경 불필요");
    expect((await proc(f.processA1)).progress).toBe(55);
    expect(await task(f.taskWorker)).toMatchObject({ status: "in_progress", progress: 60 });
  });
});

describe("업무 진행상태: 가장 최근 작업일의 승인 보고를 따른다", () => {
  it("완료 보고가 먼저 승인된 뒤 이전 작업일 일보를 승인해도 업무가 되돌아가지 않는다", async () => {
    await approvedReport(f, f.worker, "2026-08-24", { task_id: f.taskWorker, status: "completed" });
    const done = await task(f.taskWorker);
    expect(done).toMatchObject({ status: "done", progress: 100 });
    expect(done.completed_at).not.toBeNull();

    await approvedReport(f, f.worker, "2026-08-23", { task_id: f.taskWorker, task_progress: 40 });
    const after = await task(f.taskWorker);
    expect(after).toMatchObject({ status: "done", progress: 100 });
    expect(after.completed_at).toEqual(done.completed_at);
  });

  it("날짜순으로 승인하면 최신 보고가 반영된다", async () => {
    await approvedReport(f, f.worker, "2026-08-23", { task_id: f.taskWorker, task_progress: 40 });
    expect(await task(f.taskWorker)).toMatchObject({ status: "in_progress", progress: 40 });
    await approvedReport(f, f.worker, "2026-08-24", { task_id: f.taskWorker, task_progress: 70, status: "on_hold" });
    expect(await task(f.taskWorker)).toMatchObject({ status: "on_hold", progress: 70 });
  });

  it("최신 보고의 승인이 취소되면 남은 승인 보고 가운데 가장 최근 값으로 돌아간다", async () => {
    await approvedReport(f, f.worker, "2026-08-23", { task_id: f.taskWorker, task_progress: 40 });
    const latest = await approvedReport(f, f.worker, "2026-08-24", { task_id: f.taskWorker, status: "completed" });
    expect(await task(f.taskWorker)).toMatchObject({ status: "done", progress: 100 });
    await revokeApproval(f, f.worker, latest);
    const back = await task(f.taskWorker);
    expect(back).toMatchObject({ status: "in_progress", progress: 40 });
    expect(back.completed_at).toBeNull();
  });

  it("이전 작업일 보고의 승인 취소는 업무에 영향을 주지 않고, 남은 승인 보고가 없으면 그대로 둔다", async () => {
    const older = await approvedReport(f, f.worker, "2026-08-23", { task_id: f.taskWorker, task_progress: 40 });
    const latest = await approvedReport(f, f.worker, "2026-08-24", { task_id: f.taskWorker, task_progress: 75 });
    await revokeApproval(f, f.worker, older);
    expect(await task(f.taskWorker)).toMatchObject({ status: "in_progress", progress: 75 });
    await revokeApproval(f, f.worker, latest);
    expect(await task(f.taskWorker)).toMatchObject({ status: "in_progress", progress: 75 });
  });
});

describe("통합 작업일보 확정과 승인 취소", () => {
  it("미래 날짜의 통합 작업일보는 저장·확정할 수 없다", async () => {
    await expect(
      asUser(f.manager, (q) => q("select save_consolidated_report($1, '2999-01-01', null, null, true)", [f.projectA])),
    ).rejects.toThrow(/미래 날짜의 통합 작업일보/);
    const [{ today }] = await sql("select kst_today()::text as today");
    await expect(
      asUser(f.manager, (q) => q("select save_consolidated_report($1, $2, null, null, true)", [f.projectA, today])),
    ).resolves.toBeTruthy();
  });

  it("확정된 날짜의 작업일보 승인이 취소되면 확정이 풀리고 다시 취합되며 관리자에게 알린다", async () => {
    const date = "2026-08-24";
    const keep = await approvedReport(f, f.worker, date, { content: "유지되는 작업" });
    const revoked = await approvedReport(f, f.worker2, date, { content: "취소될 작업" });
    await asUser(f.manager, (q) => q("select save_consolidated_report($1, $2, '맑음', '확정', true)", [f.projectA, date]));

    // 대표이사가 수정 요청을 승인 → 확정한 현장관리자에게 알림
    await revokeApproval(f, f.worker2, revoked, f.ceo);
    const [row] = await sql(
      "select is_finalized, finalized_by, weather, snapshot from consolidated_reports where project_id = $1 and report_date = $2",
      [f.projectA, date],
    );
    expect(row).toMatchObject({ is_finalized: false, finalized_by: null, weather: "맑음" });
    expect(row.snapshot.worker_count).toBe(1);
    expect(row.snapshot.reports.map((r: any) => r.report_id)).toEqual([keep]);

    const notes = await sql(
      "select user_id, link, project_id from notifications where type = 'consolidated_reopened' and project_id = $1",
      [f.projectA],
    );
    expect(notes).toEqual([{ user_id: f.manager, link: `/consolidated?date=${date}`, project_id: f.projectA }]);
  });

  it("유일한 현장관리자가 직접 승인 취소한 경우에는 회장·대표이사에게 알린다", async () => {
    const date = "2026-08-25";
    const id = await approvedReport(f, f.worker, date, { content: "작업" });
    await asUser(f.manager, (q) => q("select save_consolidated_report($1, $2, null, null, true)", [f.projectA, date]));
    await revokeApproval(f, f.worker, id);
    const notes = await sql(
      `select n.user_id, p.global_role is not null as executive
       from notifications n join profiles p on p.id = n.user_id
       where n.type = 'consolidated_reopened' and n.project_id = $1`,
      [f.projectA],
    );
    expect(notes.map((n) => n.user_id)).toEqual(expect.arrayContaining([f.chairman, f.ceo]));
    expect(notes.every((n) => n.executive)).toBe(true);
  });

  it("확정되지 않은 날짜는 알림 없이 다시 취합만 한다", async () => {
    const id = await approvedReport(f, f.worker, "2026-08-26", { content: "작업" });
    await revokeApproval(f, f.worker, id);
    const [row] = await sql(
      "select is_finalized, snapshot from consolidated_reports where project_id = $1 and report_date = '2026-08-26'",
      [f.projectA],
    );
    expect(row.is_finalized).toBe(false);
    expect(row.snapshot.worker_count).toBe(0);
    expect(
      await sql("select 1 from notifications where type = 'consolidated_reopened' and project_id = $1", [f.projectA]),
    ).toHaveLength(0);
  });
});

describe("지연 판정", () => {
  const add = async (name: string, startOffset: number, endOffset: number, progress = 0) =>
    (
      await sql(
        `insert into processes (project_id, name, planned_start, planned_end, progress)
         values ($1, $2, kst_today() + $3::int, kst_today() + $4::int, $5) returning id`,
        [f.projectA, name, startOffset, endOffset, progress],
      )
    )[0].id as string;
  const status = async (id: string) =>
    (await sql("select is_delayed, planned_progress::float from process_status where id = $1", [id]))[0];

  it("계획 시작일 당일에는 지연으로 표시하지 않는다 (어제까지의 계획률과 비교)", async () => {
    const today = await add("오늘 시작", 0, 4);
    // 화면에 보이는 계획률은 오늘 기준 그대로(5일 중 1일 = 20%)
    expect(await status(today)).toEqual({ is_delayed: false, planned_progress: 20 });
  });

  it("어제까지의 계획 대비 10%p 이상 뒤처지면 지연이다", async () => {
    const started = await add("이틀 전 시작", -2, 2); // 어제까지 계획 40%
    expect((await status(started)).is_delayed).toBe(true);
    const onTrack = await add("이틀 전 시작·정상", -2, 2, 35);
    expect((await status(onTrack)).is_delayed).toBe(false);
  });

  it("계획 종료일이 지난 미완료 공정은 지연이다", async () => {
    const overdue = await add("기한 초과", -10, -1, 95);
    expect((await status(overdue)).is_delayed).toBe(true);
    const finished = await add("완료", -10, -1, 100);
    expect((await status(finished)).is_delayed).toBe(false);
  });
});
