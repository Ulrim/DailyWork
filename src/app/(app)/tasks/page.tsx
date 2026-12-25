import type { Metadata } from "next";
import Link from "next/link";
import { loadProjectPeople } from "@/components/tasks/people";
import { PersonFilter } from "@/components/tasks/person-filter";
import { TaskBoard, type TaskRow } from "@/components/tasks/task-board";
import { PageHeader } from "@/components/ui/misc";
import { TASK_STATUS } from "@/lib/constants";
import { today } from "@/lib/dates";
import { fetchAll, fetchByIds } from "@/lib/paging";
import { requireProject } from "@/lib/session";
import type { Task, TaskStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { uuidSchema } from "@/lib/validation";

export const metadata: Metadata = { title: "업무" };

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ scope?: string; status?: string; assignee?: string }> }) {
  const session = await requireProject();
  const { supabase, project, userId, isInternal, isManager } = session;
  const params = await searchParams;
  const scope = !isInternal ? "mine" : params.scope === "mine" || params.scope === "all" ? params.scope : isManager ? "all" : "mine";
  const status = (Object.keys(TASK_STATUS) as TaskStatus[]).find((s) => s === params.status);

  const [processes, people] = await Promise.all([
    supabase.from("processes").select("id, name").eq("project_id", project.id).order("sort_order"),
    loadProjectPeople(supabase, project.id, { withExecutives: isManager }),
  ]);
  // 개인별 보기: 관리자만, 이 사업장 구성원(또는 경영진)으로 확인된 사람만 받는다
  const assignee =
    isManager && uuidSchema.safeParse(params.assignee).success && people.some((p) => p.id === params.assignee) ? params.assignee! : "";

  // 업무가 1,000건을 넘어도 빠지지 않도록 나눠서 끝까지 읽는다 (정렬은 유일한 id 로 끝나야 한다)
  const tasks = await fetchAll<Task>((from, to) => {
    let query = supabase
      .from("tasks")
      .select("*")
      .eq("project_id", project.id)
      .order("due_date", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: false })
      .order("id");
    if (assignee) query = query.eq("assignee_id", assignee);
    else if (scope === "mine") query = query.eq("assignee_id", userId);
    if (status) query = query.eq("status", status);
    return query.range(from, to).returns<Task[]>();
  });
  const list = tasks.data;
  const loadNotice = tasks.error
    ? "업무를 모두 불러오지 못했습니다. 새로고침 후 다시 확인해 주세요."
    : tasks.truncated
      ? `업무가 너무 많아 ${list.length.toLocaleString("ko-KR")}건만 표시합니다. 상태나 담당자로 좁혀 확인해 주세요.`
      : null;

  const personName = new Map(people.map((p) => [p.id, p.name]));
  // 사업장에서 빠진 사람에게 배정됐던 업무의 담당자 이름
  const unknownIds = [...new Set(list.map((t) => t.assignee_id))].filter((id) => !personName.has(id));
  const { data: others } = await fetchByIds<{ id: string; full_name: string }>(unknownIds, (ids, from, to) =>
    supabase.from("profiles").select("id, full_name").in("id", ids).order("id").range(from, to),
  );
  for (const p of others) personName.set(p.id, p.full_name);
  const processName = new Map((processes.data ?? []).map((p) => [p.id as string, p.name as string]));

  const memberOptions = people.filter((p) => p.active).map((p) => ({ id: p.id, label: p.label }));
  const filterOptions = people.map((p) => ({ id: p.id, label: p.active ? p.label : `${p.label} · 비활성` }));

  const rows: TaskRow[] = list.map((t) => ({
    ...t,
    process_name: t.process_id ? (processName.get(t.process_id) ?? null) : null,
    assignee_name: personName.get(t.assignee_id) ?? "-",
  }));

  const link = (patch: Record<string, string | undefined>) => {
    const qs = Object.entries({ scope, status, assignee: assignee || undefined, ...patch })
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
      .join("&");
    return qs ? `/tasks?${qs}` : "/tasks";
  };
  const chip = (active: boolean) =>
    cn(
      "flex h-9 shrink-0 items-center rounded-full border px-3.5 text-sm font-medium",
      active ? "border-brand-700 bg-brand-700 text-white" : "border-gray-300 bg-white text-gray-700",
    );

  return (
    <>
      <PageHeader title="업무" description={isInternal ? "배정된 업무와 진행상태를 관리합니다." : "배정받은 업무를 확인합니다."} />
      <div className="mb-3 space-y-2">
        {isInternal && (
          <div className="flex flex-wrap items-center gap-2">
            <Link href={link({ scope: "mine", assignee: undefined })} className={chip(!assignee && scope === "mine")}>내 업무</Link>
            <Link href={link({ scope: "all", assignee: undefined })} className={chip(!assignee && scope === "all")}>전체</Link>
            {isManager && (
              <PersonFilter
                id="task-filter-assignee"
                label="담당자별 보기"
                param="assignee"
                basePath="/tasks"
                query={{ scope: "all", status }}
                value={assignee}
                people={filterOptions}
                allLabel="담당자 전체"
              />
            )}
          </div>
        )}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <Link href={link({ status: undefined })} className={chip(!status)}>전체 상태</Link>
          {(Object.keys(TASK_STATUS) as TaskStatus[]).map((s) => (
            <Link key={s} href={link({ status: s })} className={chip(status === s)}>
              {TASK_STATUS[s].label}
            </Link>
          ))}
        </div>
      </div>
      {assignee && (
        <p className="mb-3 text-sm text-gray-600" data-testid="task-filter-summary">
          <strong className="font-semibold text-gray-900">{personName.get(assignee)}</strong>님에게 배정된 업무 {rows.length}건
        </p>
      )}
      {loadNotice && (
        <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-800">
          {loadNotice}
        </p>
      )}
      <TaskBoard
        tasks={rows}
        options={{ members: memberOptions, processes: (processes.data ?? []) as { id: string; name: string }[] }}
        isManager={isManager}
        userId={userId}
        today={today()}
      />
    </>
  );
}
