import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  approvedReport,
  asUser,
  createFixture,
  createReport,
  createUser,
  pool,
  requestChange,
  sql,
  submit,
  type Fixture,
} from "./helpers";

let f: Fixture;
beforeAll(async () => {
  f = await createFixture();
});
afterAll(() => pool.end());

const addMember = (actor: string, project: string, user: string, role = "partner") =>
  asUser(actor, (q) =>
    q("insert into project_members (project_id, user_id, role) values ($1, $2, $3) returning user_id", [
      project,
      user,
      role,
    ]),
  );
const canManage = async (actor: string, target: string) =>
  (await asUser(actor, (q) => q("select can_manage_account($1) as ok", [target])))[0].ok as boolean;

describe("사업장 구성원 등록 규칙 (타 사업장 계정 끌어오기 차단)", () => {
  it("현장관리자는 다른 사업장 소속 계정이나 회장·대표이사를 자기 사업장에 등록할 수 없다", async () => {
    await expect(addMember(f.managerB, f.projectB, f.worker)).rejects.toThrow(/이미 다른 사업장에 소속된 사용자/);
    await expect(addMember(f.managerB, f.projectB, f.manager)).rejects.toThrow(/이미 다른 사업장에 소속된 사용자/);
    await expect(addMember(f.managerB, f.projectB, f.chairman)).rejects.toThrow(/회장·대표이사 계정은/);
    // 등록에 실패했으므로 타 사업장 구성원의 프로필도 보이지 않는다
    const visible = await asUser(f.managerB, (q) => q("select id from profiles"));
    expect(visible.map((p) => p.id)).toEqual([f.managerB]);
  });

  it("현장관리자는 본인이 발급한 새 계정만 등록할 수 있고, 회장/대표이사는 겸직도 등록할 수 있다", async () => {
    const fresh = await createUser("신규 협력업체", { createdBy: f.managerB });
    await expect(addMember(f.managerB, f.projectB, fresh)).resolves.toHaveLength(1);
    // 남이 발급했거나 소속이 없는 기존 계정은 끌어올 수 없다 (등록 후 비밀번호 초기화로 가로채는 경로 차단)
    const unassigned = await createUser("미배정 계정", { createdBy: f.ceo });
    await expect(addMember(f.managerB, f.projectB, unassigned)).rejects.toThrow(/기존 계정은 회장 또는 대표이사만/);
    expect(
      (await asUser(f.managerB, (q) => q("select can_manage_account($1) as ok", [unassigned])))[0].ok,
    ).toBe(false);
    await expect(addMember(f.ceo, f.projectB, unassigned)).resolves.toHaveLength(1);
    // 발급자 표시는 본인도 회장/대표이사도 직접 바꿀 수 없다
    const other = await createUser("발급자 변조 대상", { createdBy: f.ceo });
    await expect(
      asUser(f.ceo, (q) => q("update profiles set created_by = $2 where id = $1", [other, f.managerB])),
    ).rejects.toThrow(/계정 발급자는 변경할 수 없습니다/);
    await expect(addMember(f.ceo, f.projectB, f.worker2, "site_worker")).resolves.toHaveLength(1);
    await sql("delete from project_members where project_id = $1 and user_id = $2", [f.projectB, f.worker2]);
  });

  it("현장관리자는 구성원 행의 사업장·사용자를 바꿔치기할 수 없다", async () => {
    const fresh = await createUser("이동 대상", { createdBy: f.managerB });
    await addMember(f.managerB, f.projectB, fresh);
    await expect(
      asUser(f.managerB, (q) =>
        q("update project_members set user_id = $3 where project_id = $1 and user_id = $2", [
          f.projectB,
          fresh,
          f.worker,
        ]),
      ),
    ).rejects.toThrow(/사업장과 사용자는 바꿀 수 없습니다/);
    // 역할 변경은 계속 가능하다
    const rows = await asUser(f.managerB, (q) =>
      q("update project_members set role = 'site_worker' where project_id = $1 and user_id = $2 returning role", [
        f.projectB,
        fresh,
      ]),
    );
    expect(rows).toEqual([{ role: "site_worker" }]);
  });

  it("권한 없는 사용자의 등록 시도는 종전처럼 RLS 가 거부한다", async () => {
    await expect(addMember(f.worker, f.projectB, f.worker, "site_worker")).rejects.toThrow(/row-level security/);
    await expect(addMember(f.manager, f.projectB, await createUser("남의 사업장"))).rejects.toThrow(
      /row-level security/,
    );
  });
});

describe("계정 관리 권한과 이력 (can_manage_account / manager_* / record_account_event)", () => {
  let shared: string; // 회장이 두 사업장에 겸직 등록한 현장팀원

  beforeAll(async () => {
    shared = await createUser("겸직 팀원");
    await addMember(f.chairman, f.projectA, shared, "site_worker");
    await addMember(f.chairman, f.projectB, shared, "site_worker");
  });

  it("현장관리자는 자기 사업장에만 속한 현장팀·협력업체 계정만 관리할 수 있다", async () => {
    expect(await canManage(f.manager, f.worker)).toBe(true);
    expect(await canManage(f.manager, f.partner)).toBe(true);
    expect(await canManage(f.manager, f.inactive)).toBe(true);
    expect(await canManage(f.manager, shared)).toBe(false); // 다른 사업장에도 소속
    expect(await canManage(f.managerB, shared)).toBe(false);
    expect(await canManage(f.manager, f.managerB)).toBe(false);
    expect(await canManage(f.manager, f.manager)).toBe(false);
    expect(await canManage(f.manager, f.chairman)).toBe(false);
    expect(await canManage(f.managerB, f.worker)).toBe(false);
    expect(await canManage(f.worker, f.worker2)).toBe(false);
    expect(await canManage(f.inactive, f.worker)).toBe(false);
    expect(await canManage(f.ceo, shared)).toBe(true);
    expect(await canManage(f.ceo, f.chairman)).toBe(true);
    expect(await canManage(f.ceo, "00000000-0000-0000-0000-000000000000")).toBe(false);
    await expect(asUser(null, (q) => q("select can_manage_account($1)", [f.worker]))).rejects.toThrow(
      /permission denied/,
    );
  });

  it("프로필 수정은 호출자를 처리자로 이력에 남긴다", async () => {
    await asUser(f.manager, (q) =>
      q("select manager_update_profile($1, ' 김현장 ', '010-1111-2222', '', '반장')", [f.worker2]),
    );
    const [p] = await sql("select full_name, phone, company, position from profiles where id = $1", [f.worker2]);
    expect(p).toEqual({ full_name: "김현장", phone: "010-1111-2222", company: null, position: "반장" });
    const [log] = await sql(
      `select actor_id, changed_fields from audit_logs
       where table_name = 'profiles' and record_id = $1 and action = 'UPDATE' order by id desc limit 1`,
      [f.worker2],
    );
    expect(log.actor_id).toBe(f.manager);
    expect(log.changed_fields).toEqual(expect.arrayContaining(["full_name", "phone", "position"]));

    await expect(
      asUser(f.manager, (q) => q("select manager_update_profile($1, '  ', null, null, null)", [f.worker2])),
    ).rejects.toThrow(/이름을 입력/);
    for (const [actor, target] of [
      [f.managerB, f.worker2],
      [f.manager, shared],
      [f.manager, f.chairman],
      [f.worker, f.worker2],
    ]) {
      await expect(
        asUser(actor, (q) => q("select manager_update_profile($1, '변조', null, null, null)", [target])),
      ).rejects.toThrow(/수정할 권한이 없습니다/);
    }
  });

  it("활성/비활성 전환도 처리자가 남고, 본인이나 관리 대상이 아닌 계정은 바꿀 수 없다", async () => {
    await asUser(f.manager, (q) => q("select manager_set_active($1, false)", [f.worker2]));
    expect((await sql("select is_active from profiles where id = $1", [f.worker2]))[0].is_active).toBe(false);
    const [log] = await sql(
      `select actor_id, new_data ->> 'is_active' as active from audit_logs
       where table_name = 'profiles' and record_id = $1 and 'is_active' = any(changed_fields) order by id desc limit 1`,
      [f.worker2],
    );
    expect(log).toEqual({ actor_id: f.manager, active: "false" });
    await asUser(f.manager, (q) => q("select manager_set_active($1, true)", [f.worker2]));
    expect((await sql("select is_active from profiles where id = $1", [f.worker2]))[0].is_active).toBe(true);

    await expect(asUser(f.ceo, (q) => q("select manager_set_active($1, false)", [f.ceo]))).rejects.toThrow(
      /본인 계정의 활성 여부/,
    );
    await expect(asUser(f.managerB, (q) => q("select manager_set_active($1, false)", [f.worker]))).rejects.toThrow(
      /관리할 권한이 없습니다/,
    );
    await expect(asUser(f.manager, (q) => q("select manager_set_active($1, false)", [shared]))).rejects.toThrow(
      /관리할 권한이 없습니다/,
    );
    // 직접 수정으로는 여전히 바꿀 수 없다
    const direct = await asUser(f.manager, (q) =>
      q("update profiles set is_active = false where id = $1 returning id", [f.worker]),
    );
    expect(direct).toHaveLength(0);
  });

  it("계정 생성·비밀번호 초기화는 이력에 남고 대상에게 비밀번호 변경을 요구한다", async () => {
    await asUser(f.manager, (q) => q("select record_account_event($1, 'password_reset')", [f.worker]));
    const [log] = await sql(
      "select project_id, action, actor_id, new_data, changed_fields from audit_logs where table_name = 'accounts' and record_id = $1",
      [f.worker],
    );
    expect(log).toEqual({
      project_id: f.projectA,
      action: "UPDATE",
      actor_id: f.manager,
      new_data: { event: "password_reset" },
      changed_fields: ["event"],
    });
    // 현장관리자가 자기 사업장 이력에서 볼 수 있다
    const seen = await asUser(f.manager, (q) => q("select id from audit_logs where table_name = 'accounts'"));
    expect(seen).toHaveLength(1);
    expect((await sql("select must_change_password as m from profiles where id = $1", [f.worker]))[0].m).toBe(true);

    await asUser(f.ceo, (q) => q("select record_account_event($1, 'created')", [shared]));
    const [created] = await sql(
      "select project_id, actor_id, new_data from audit_logs where table_name = 'accounts' and record_id = $1",
      [shared],
    );
    expect(created).toEqual({ project_id: null, actor_id: f.ceo, new_data: { event: "created" } });

    await expect(
      asUser(f.manager, (q) => q("select record_account_event($1, 'deleted')", [f.worker])),
    ).rejects.toThrow(/잘못된 계정 이벤트/);
    for (const [actor, target] of [
      [f.managerB, f.worker],
      [f.manager, shared],
      [f.worker2, f.worker],
    ]) {
      await expect(
        asUser(actor, (q) => q("select record_account_event($1, 'password_reset')", [target])),
      ).rejects.toThrow(/관리할 권한이 없습니다/);
    }
  });

  it("비밀번호 변경 필요 표시는 본인도 관리자도 직접 고칠 수 없고 password_changed 로만 지운다", async () => {
    await sql("update profiles set must_change_password = true where id = $1", [f.worker]);
    await expect(
      asUser(f.worker, (q) => q("update profiles set must_change_password = false where id = $1", [f.worker])),
    ).rejects.toThrow(/직접 바꿀 수 없습니다/);
    await expect(
      asUser(f.ceo, (q) => q("update profiles set must_change_password = false where id = $1", [f.worker])),
    ).rejects.toThrow(/직접 바꿀 수 없습니다/);
    // 다른 사람이 호출해도 본인 것만 지워진다
    await asUser(f.worker2, (q) => q("select password_changed()"));
    expect((await sql("select must_change_password as m from profiles where id = $1", [f.worker]))[0].m).toBe(true);
    await asUser(f.worker, (q) => q("select password_changed()"));
    expect((await sql("select must_change_password as m from profiles where id = $1", [f.worker]))[0].m).toBe(false);
  });
});

describe("프로필 조회 범위", () => {
  it("협력업체는 본인과 같은 사업장의 현장관리자 프로필만 볼 수 있다", async () => {
    const otherPartner = await createUser("다른 협력업체", { company: "경쟁사", createdBy: f.manager });
    await addMember(f.manager, f.projectA, otherPartner);
    const rows = await asUser(f.partner, (q) => q("select id from profiles order by id"));
    expect(rows.map((r) => r.id)).toEqual([f.partner, f.manager].sort());
    expect(
      (await asUser(f.partner, (q) => q("select shares_project_with($1) as ok", [f.worker])))[0].ok,
    ).toBe(false);
  });

  it("내부 구성원은 같은 사업장 구성원을 모두 보고, 타 사업장 구성원은 보지 못한다", async () => {
    const rows = await asUser(f.worker, (q) => q("select id from profiles"));
    const ids = rows.map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining([f.worker, f.worker2, f.manager, f.partner, f.inactive]));
    expect(ids).not.toContain(f.managerB);
    expect(ids).not.toContain(f.chairman);
    const all = await asUser(f.chairman, (q) => q("select id from profiles where id = any($1)", [[f.managerB, f.partner]]));
    expect(all).toHaveLength(2);
  });
});

describe("알림", () => {
  it("유일한 현장관리자가 제출·수정 요청하면 회장·대표이사에게 알린다", async () => {
    const id = await createReport(f, f.manager, "2026-09-01");
    await submit(f.manager, id);
    const link = `/reports/${id}`;
    // 회장·대표이사는 전사 역할이므로 등록된 모든 회장·대표이사가 대상이다 (현장팀·협력업체는 아님)
    const recipients = (type: string) =>
      sql(
        `select n.user_id, p.global_role is not null as executive
         from notifications n join profiles p on p.id = n.user_id
         where n.type = $1 and n.link = $2`,
        [type, link],
      );
    const submitted = await recipients("report_submitted");
    expect(submitted.map((n) => n.user_id)).toEqual(expect.arrayContaining([f.chairman, f.ceo]));
    expect(submitted.every((n) => n.executive)).toBe(true);

    await asUser(f.ceo, (q) => q("select review_report($1, 'approved', null)", [id]));
    await requestChange(f.manager, id);
    const requested = await recipients("change_requested");
    expect(requested.map((n) => n.user_id)).toEqual(expect.arrayContaining([f.chairman, f.ceo]));
    expect(requested.every((n) => n.executive)).toBe(true);
  });

  it("다른 현장관리자가 있으면 그 관리자에게만 알리고, 현장팀의 제출은 종전처럼 현장관리자에게 간다", async () => {
    const g = await createFixture();
    const second = await createUser("부관리자");
    await addMember(g.ceo, g.projectA, second, "site_manager");
    const own = await createReport(g, g.manager, "2026-09-01");
    await submit(g.manager, own);
    const rows = await sql("select user_id from notifications where type = 'report_submitted' and link = $1", [
      `/reports/${own}`,
    ]);
    expect(rows.map((n) => n.user_id)).toEqual([second]);

    const byWorker = await createReport(g, g.worker, "2026-09-01");
    await submit(g.worker, byWorker);
    const toManagers = await sql(
      "select user_id from notifications where type = 'report_submitted' and link = $1 order by user_id",
      [`/reports/${byWorker}`],
    );
    expect(toManagers.map((n) => n.user_id)).toEqual([g.manager, second].sort());
  });

  it("비활성 계정에는 알림을 만들지 않는다", async () => {
    await asUser(f.manager, (q) =>
      q("insert into tasks (project_id, title, assignee_id) values ($1, '퇴사자 업무', $2)", [f.projectA, f.inactive]),
    );
    expect(await sql("select 1 from notifications where user_id = $1", [f.inactive])).toHaveLength(0);
  });

  it("미제출자에게 제출 알림을 보낸다 (관리자 전용)", async () => {
    const g = await createFixture();
    const date = "2026-09-02";
    await approvedReport(g, g.worker, date, { content: "승인된 작업" });
    await createReport(g, g.worker2, date); // 작성중 = 미제출
    await expect(
      asUser(g.worker, (q) => q("select remind_unsubmitted($1, $2)", [g.projectA, date])),
    ).rejects.toThrow(/관리자만/);
    await expect(
      asUser(g.managerB, (q) => q("select remind_unsubmitted($1, $2)", [g.projectA, date])),
    ).rejects.toThrow(/관리자만/);
    await expect(
      asUser(g.manager, (q) => q("select remind_unsubmitted($1, '2999-01-01')", [g.projectA])),
    ).rejects.toThrow(/미래 날짜/);

    // 현장관리자 호출: 본인·제출자·협력업체·비활성 계정을 뺀 현장팀원2 한 명
    const [{ n }] = await asUser(g.manager, (q) => q("select remind_unsubmitted($1, $2) as n", [g.projectA, date]));
    expect(n).toBe(1);
    const notes = await sql(
      "select user_id, link, project_id, title from notifications where type = 'report_reminder' and project_id = $1",
      [g.projectA],
    );
    expect(notes).toEqual([
      { user_id: g.worker2, link: `/reports/new?date=${date}`, project_id: g.projectA, title: "작업일보를 제출해 주세요" },
    ]);
    // 대표이사 호출: 미제출 현장관리자도 대상이 된다. 아직 읽지 않은 같은 알림이 있는 사람에게는 다시 보내지 않는다.
    const [{ n: byCeo }] = await asUser(g.ceo, (q) => q("select remind_unsubmitted($1, $2) as n", [g.projectA, date]));
    expect(byCeo).toBe(1);
    const [{ n: again }] = await asUser(g.ceo, (q) => q("select remind_unsubmitted($1, $2) as n", [g.projectA, date]));
    expect(again).toBe(0);
    // 읽은 뒤에는 다시 보낼 수 있다
    await sql("update notifications set is_read = true where type = 'report_reminder' and user_id = $1", [g.worker2]);
    const [{ n: afterRead }] = await asUser(g.manager, (q) => q("select remind_unsubmitted($1, $2) as n", [g.projectA, date]));
    expect(afterRead).toBe(1);
  });

  it("알림은 읽음 표시만 바꿀 수 있다", async () => {
    await sql("insert into notifications (user_id, type, title) values ($1, 'test', '원래 제목')", [f.worker]);
    await expect(
      asUser(f.worker, (q) => q("update notifications set title = '변조' where user_id = $1", [f.worker])),
    ).rejects.toThrow(/permission denied/);
    const rows = await asUser(f.worker, (q) =>
      q("update notifications set is_read = true where type = 'test' returning is_read"),
    );
    expect(rows).toEqual([{ is_read: true }]);
  });
});

describe("작업일보 상태 보호: 설정값(GUC) 위조로 우회할 수 없다", () => {
  it("app.status_change 를 켜도 작성자가 상태·승인 정보를 직접 바꿀 수 없다", async () => {
    const id = await createReport(f, f.worker, "2026-09-03");
    await expect(
      asUser(f.worker, async (q) => {
        await q("select set_config('app.status_change', 'on', true)");
        return q("update daily_reports set status = 'approved', approved_by = $2, approved_at = now() where id = $1", [
          id,
          f.chairman,
        ]);
      }),
    ).rejects.toThrow(/제출·승인 절차를 통해서만|row-level security/);
    const [forced] = await asUser(f.worker2, async (q) => {
      await q("select set_config('app.status_change', 'on', true)");
      return q(
        `insert into daily_reports (project_id, author_id, work_date, start_time, end_time, status, approved_by)
         values ($1, $2, '2026-09-03', '08:00', '17:00', 'approved', $3) returning status, approved_by`,
        [f.projectA, f.worker2, f.chairman],
      );
    });
    expect(forced).toEqual({ status: "draft", approved_by: null });
    expect((await sql("select status from daily_reports where id = $1", [id]))[0].status).toBe("draft");
  });

  it("실적 기록 관련 설정값을 위조해도 공정 실적 기록에 영향이 없다", async () => {
    await asUser(f.manager, async (q) => {
      await q("select set_config('app.progress_log_date', '2020-01-01', true)");
      await q("select set_config('app.progress_report_id', $1, true)", [f.taskWorker]);
      await q("update processes set progress = 33 where id = $1", [f.processA2]);
    });
    const rows = await sql(
      "select log_date = kst_today() as today, source_report_id, recorded_by from process_progress_logs where process_id = $1",
      [f.processA2],
    );
    expect(rows).toEqual([{ today: true, source_report_id: null, recorded_by: f.manager }]);
  });

  it("서버(service_role)와 업무 함수는 상태를 바꿀 수 있다", async () => {
    const id = await createReport(f, f.worker, "2026-09-04");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role service_role");
      await client.query("update daily_reports set status = 'submitted', submitted_at = now() where id = $1", [id]);
      await client.query("rollback");
    } finally {
      client.release();
    }
    await submit(f.worker, id);
    expect((await sql("select status from daily_reports where id = $1", [id]))[0].status).toBe("submitted");
  });
});

describe("작성자·등록 시각 위조 방지", () => {
  it("일정의 등록자는 호출자로 고정되고 다른 사업장의 공정은 연결할 수 없다", async () => {
    const insert = (processId: string | null) =>
      asUser(f.manager, (q) =>
        q(
          `insert into schedule_events (project_id, title, start_date, end_date, created_by, process_id, created_at)
           values ($1, '자재 반입', '2026-09-01', '2026-09-02', $2, $3, '2000-01-01') returning id, created_by, created_at > now() - interval '1 minute' as fresh`,
          [f.projectA, f.chairman, processId],
        ),
      );
    await expect(insert(f.processB1)).rejects.toThrow(/다른 사업장의 공정/);
    const [row] = await insert(f.processA1);
    expect(row).toMatchObject({ created_by: f.manager, fresh: true });

    const [updated] = await asUser(f.manager, (q) =>
      q(
        "update schedule_events set created_by = $2, created_at = '2000-01-01', title = '자재 반입(변경)' where id = $1 returning created_by, created_at > now() - interval '1 minute' as fresh, title",
        [row.id, f.chairman],
      ),
    );
    expect(updated).toEqual({ created_by: f.manager, fresh: true, title: "자재 반입(변경)" });
    await expect(
      asUser(f.manager, (q) => q("update schedule_events set process_id = $2 where id = $1", [row.id, f.processB1])),
    ).rejects.toThrow(/다른 사업장의 공정/);
  });

  it("업무의 배정자와 등록 시각은 수정으로 바꿀 수 없다", async () => {
    const [created] = await asUser(f.manager, (q) =>
      q("insert into tasks (project_id, title, assignee_id, assigned_by) values ($1, '배정 테스트', $2, $3) returning id, assigned_by", [
        f.projectA,
        f.worker,
        f.chairman,
      ]),
    );
    expect(created.assigned_by).toBe(f.manager);
    const [row] = await asUser(f.ceo, (q) =>
      q(
        "update tasks set assigned_by = $2, created_at = '2000-01-01', priority = 'high' where id = $1 returning assigned_by, created_at > now() - interval '1 minute' as fresh, priority",
        [created.id, f.chairman],
      ),
    );
    expect(row).toEqual({ assigned_by: f.manager, fresh: true, priority: "high" });
  });

  it("작업일보·프로필의 등록 시각은 본인도 바꿀 수 없다", async () => {
    const id = await createReport(f, f.worker, "2026-09-05");
    const [report] = await asUser(f.worker, (q) =>
      q("update daily_reports set created_at = '2000-01-01', notes = '메모' where id = $1 returning created_at > now() - interval '1 minute' as fresh", [id]),
    );
    expect(report.fresh).toBe(true);
    const [backdated] = await asUser(f.worker2, (q) =>
      q(
        `insert into daily_reports (project_id, author_id, work_date, start_time, end_time, created_at)
         values ($1, $2, '2026-09-05', '08:00', '17:00', '2000-01-01') returning created_at > now() - interval '1 minute' as fresh`,
        [f.projectA, f.worker2],
      ),
    );
    expect(backdated.fresh).toBe(true);
    const [profile] = await asUser(f.worker, (q) =>
      q("update profiles set created_at = '2000-01-01' where id = $1 returning created_at > '2001-01-01' as kept", [f.worker]),
    );
    expect(profile.kept).toBe(true);
  });
});

describe("사진 수 제한", () => {
  it("작업일보당 사진 기록은 20장까지만 등록된다", async () => {
    const id = await createReport(f, f.worker, "2026-09-06");
    const add = (n: number) =>
      asUser(f.worker, (q) =>
        q("insert into report_photos (report_id, project_id, storage_path) values ($1, $2, $3)", [
          id,
          f.projectA,
          `${f.projectA}/${id}/photo-${n}.jpg`,
        ]),
      );
    for (let n = 1; n <= 20; n += 1) await add(n);
    await expect(add(21)).rejects.toThrow(/사진은 작업일보당 20장까지 등록할 수 있습니다\./);
    // 한 장 지우면 다시 등록할 수 있다
    await asUser(f.worker, (q) => q("delete from report_photos where storage_path like $1", [`%/${id}/photo-1.jpg`]));
    await expect(add(21)).resolves.toBeDefined();
    expect((await sql("select count(*)::int as n from report_photos where report_id = $1", [id]))[0].n).toBe(20);
  });

  it("동시에 올려도 20장을 넘지 않는다", async () => {
    const id = await createReport(f, f.worker2, "2026-09-06");
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, (_, n) =>
        asUser(f.worker2, (q) =>
          q("insert into report_photos (report_id, project_id, storage_path) values ($1, $2, $3)", [
            id,
            f.projectA,
            `${f.projectA}/${id}/p-${n}.jpg`,
          ]),
        ),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(20);
    expect((await sql("select count(*)::int as n from report_photos where report_id = $1", [id]))[0].n).toBe(20);
  });

  it("저장소에는 작업일보 폴더당 40개까지만 올릴 수 있다", async () => {
    const id = await createReport(f, f.worker, "2026-09-07");
    const upload = (n: number) =>
      asUser(f.worker, (q) =>
        q("insert into storage.objects (bucket_id, name) values ('report-photos', $1)", [
          `${f.projectA}/${id}/raw-${n}.jpg`,
        ]),
      );
    for (let n = 1; n <= 40; n += 1) await upload(n);
    await expect(upload(41)).rejects.toThrow(/row-level security/);
    // 다른 작업일보 폴더에는 영향이 없다
    const other = await createReport(f, f.worker, "2026-09-08");
    await asUser(f.worker, (q) =>
      q("insert into storage.objects (bucket_id, name) values ('report-photos', $1)", [`${f.projectA}/${other}/a.jpg`]),
    );
  });
});

describe("비활성 계정", () => {
  it("본인 프로필은 읽을 수 있지만 수정할 수 없고, 알림·소속 정보도 볼 수 없다", async () => {
    await sql("insert into notifications (user_id, type, title) values ($1, 'test', '남은 알림')", [f.inactive]);
    const own = await asUser(f.inactive, (q) => q("select id, is_active from profiles"));
    expect(own).toEqual([{ id: f.inactive, is_active: false }]);
    const updated = await asUser(f.inactive, (q) =>
      q("update profiles set full_name = '변조' where id = $1 returning id", [f.inactive]),
    );
    expect(updated).toHaveLength(0);
    expect(await asUser(f.inactive, (q) => q("select id from notifications"))).toHaveLength(0);
    expect(await asUser(f.inactive, (q) => q("select user_id from project_members"))).toHaveLength(0);
    await expect(asUser(f.inactive, (q) => q("select password_changed()"))).resolves.toBeDefined();
  });
});

describe("권한 기본값과 함수 실행 권한", () => {
  // 로그인 사용자가 직접 호출해도 되는 함수 전체 목록. 함수를 추가·삭제하면 여기도 함께 고친다.
  const CALLABLE = [
    "can_edit_report",
    "can_manage_account",
    "can_upload_report_photo",
    "is_active_user",
    "is_executive",
    "is_internal_member",
    "is_project_manager",
    "is_project_member",
    "kst_today",
    "latest_progress_log",
    "manager_set_active",
    "manager_update_profile",
    "my_project_ids",
    "password_changed",
    "planned_progress",
    "process_progress_at",
    "project_progress",
    "project_role",
    "record_account_event",
    "remind_unsubmitted",
    "request_report_change",
    "review_change_request",
    "review_report",
    "save_consolidated_report",
    "save_report",
    "shares_project_with",
    "submission_status",
    "submit_report",
    "update_my_task",
    "visible_profile_ids",
  ];
  // 이 마이그레이션이 만든 함수만 본다 (확장 모듈이 public 에 설치한 함수 제외)
  const OWN_FUNCTIONS = `
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`;

  it("비로그인(anon)·PUBLIC 은 어떤 함수도 실행할 수 없다", async () => {
    const rows = await sql(
      `select p.proname ${OWN_FUNCTIONS}
         and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute'))`,
    );
    expect(rows).toEqual([]);
  });

  it("로그인 사용자는 허용 목록의 함수만 실행할 수 있다 (내부 함수·트리거 함수는 제외)", async () => {
    const rows = await sql(
      `select p.proname ${OWN_FUNCTIONS} and has_function_privilege('authenticated', p.oid, 'execute') order by 1`,
    );
    expect(rows.map((r) => r.proname)).toEqual(CALLABLE);
    for (const call of [
      "notify($1, null, 't', 't', null, null)",
      "notify_managers(null, 't', 't', null, null)",
      "recompute_process_progress($1)",
      "sync_report_progress($1)",
      "refresh_consolidated_report($1, current_date)",
      "refresh_consolidated_progress($1, current_date)",
      "build_consolidated_snapshot($1, current_date)",
      "latest_task_report_item($1)",
    ]) {
      const params = call.includes("$1") ? [f.manager] : [];
      await expect(asUser(f.manager, (q) => q(`select public.${call}`, params))).rejects.toThrow(
        /permission denied for function/,
      );
    }
    const service = await sql(
      `select count(*)::int as n ${OWN_FUNCTIONS} and not has_function_privilege('service_role', p.oid, 'execute')`,
    );
    expect(service[0].n).toBe(0);
  });

  it("모든 테이블에 RLS 가 켜져 있고 anon 은 권한이 없으며 authenticated 는 필요한 권한만 갖는다", async () => {
    const noRls = await sql(
      "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity",
    );
    expect(noRls).toEqual([]);
    const grants = await sql(
      `select grantee, table_name, privilege_type from information_schema.role_table_grants
       where table_schema = 'public'
         and (grantee in ('anon', 'PUBLIC')
              or (grantee = 'authenticated' and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')))`,
    );
    expect(grants).toEqual([]);
    const anonSequences = await sql(
      `select s.relname
       from (select c.oid, c.relname from pg_class c
             where c.relnamespace = 'public'::regnamespace and c.relkind = 'S' offset 0) s
       where has_sequence_privilege('anon', s.oid, 'usage')`,
    );
    expect(anonSequences).toEqual([]);
  });

  it("이후 마이그레이션에서 만드는 함수·테이블은 명시적으로 허용하기 전까지 닫혀 있다", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "create function public.zz_future() returns int language sql security definer as $$ select 1 $$",
      );
      await client.query("create table public.zz_future_table (id int primary key)");
      await client.query("create sequence public.zz_future_seq");
      const { rows } = await client.query(
        `select r as role,
                has_function_privilege(r, 'public.zz_future()', 'execute') as fn,
                has_table_privilege(r, 'public.zz_future_table', 'select') as tbl
         from unnest(array['anon', 'authenticated', 'public']) r order by 1`,
      );
      expect(rows).toEqual([
        { role: "anon", fn: false, tbl: false },
        { role: "authenticated", fn: false, tbl: false },
        { role: "public", fn: false, tbl: false },
      ]);
      const seq = await client.query("select has_sequence_privilege('anon', 'public.zz_future_seq', 'usage') as ok");
      expect(seq.rows[0].ok).toBe(false);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

describe("RLS 성능: 권한 판별을 행마다 하지 않는다", () => {
  it("변경 이력 조회 계획에 행 단위 함수 호출이 없고, 대량 건수도 빠르게 센다", async () => {
    await sql(
      `insert into audit_logs (project_id, table_name, record_id, action)
       select $1, 'bulk_test', gen_random_uuid(), 'INSERT' from generate_series(1, 30000)`,
      [f.projectA],
    );
    await sql("analyze audit_logs");
    const started = Date.now();
    const { plan, count, other } = await asUser(f.manager, async (q) => {
      const lines = await q("explain select count(*) from audit_logs where project_id = $1", [f.projectA]);
      const [{ n }] = await q("select count(*)::int as n from audit_logs where table_name = 'bulk_test'");
      const [{ n: hidden }] = await q("select count(*)::int as n from audit_logs where project_id is distinct from $1", [
        f.projectA,
      ]);
      return { plan: lines.map((l) => l["QUERY PLAN"]).join("\n"), count: n, other: hidden };
    });
    expect(count).toBe(30000);
    expect(other).toBe(0); // 관리 사업장 밖의 이력(타 사업장·project_id 없음)은 여전히 보이지 않는다
    expect(plan).not.toMatch(/is_project_manager|project_role/);
    expect(plan).toMatch(/InitPlan|SubPlan/);
    // 행 단위 평가였다면 3만 건에 수 초가 걸린다
    expect(Date.now() - started).toBeLessThan(2000);
    await sql("delete from audit_logs where table_name = 'bulk_test'");
  });

  it("주요 조회 정책이 초기 계획(InitPlan)·해시 서브플랜으로 평가된다", async () => {
    for (const table of ["daily_reports", "tasks", "processes", "notifications", "consolidated_reports"]) {
      const lines = await asUser(f.worker, (q) => q(`explain select * from ${table}`));
      const plan = lines.map((l) => l["QUERY PLAN"]).join("\n");
      expect(plan, table).not.toMatch(/is_project_member|is_project_manager|is_internal_member|project_role/);
    }
  });
});
