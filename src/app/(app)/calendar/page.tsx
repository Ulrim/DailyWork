import type { Metadata } from "next";
import Link from "next/link";
import { EventDialog } from "@/components/calendar/event-dialog";
import { loadProjectPeople } from "@/components/tasks/people";
import { PersonFilter } from "@/components/tasks/person-filter";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/misc";
import { EVENT_TYPE, REPORT_STATUS, TASK_STATUS, type Tone } from "@/lib/constants";
import {
  addDays, addMonths, dayOfWeek, eachDay, endOfMonth, formatDate, formatShortDate, isDateString, startOfMonth, startOfWeek, today,
} from "@/lib/dates";
import { fetchAll, fetchByIds } from "@/lib/paging";
import { requireProject } from "@/lib/session";
import type { DailyReport, ScheduleEvent, Task } from "@/lib/types";
import { cn } from "@/lib/utils";
import { uuidSchema } from "@/lib/validation";

export const metadata: Metadata = { title: "캘린더" };

const DOT: Record<Tone, string> = {
  gray: "bg-gray-400", green: "bg-emerald-500", blue: "bg-sky-500", amber: "bg-amber-500", red: "bg-red-500", purple: "bg-violet-500",
};
const CHIP: Record<Tone, string> = {
  gray: "bg-gray-100 text-gray-700", green: "bg-emerald-50 text-emerald-800", blue: "bg-sky-50 text-sky-800",
  amber: "bg-amber-50 text-amber-800", red: "bg-red-50 text-red-700", purple: "bg-violet-50 text-violet-800",
};
const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; view?: string; day?: string; person?: string }>;
}) {
  const session = await requireProject();
  const { supabase, project, userId, isManager, isInternal } = session;
  const params = await searchParams;
  const now = today();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? "") ? params.month! : now.slice(0, 7);
  const first = startOfMonth(`${month}-01`);
  const last = endOfMonth(first);
  // 협력업체는 전체 일정을 볼 수 없으므로 내 일정만 제공한다
  const view = isInternal && params.view !== "mine" ? "all" : "mine";
  const day = isDateString(params.day) && params.day.startsWith(month) ? params.day : now.startsWith(month) ? now : first;

  const gridStart = startOfWeek(first);
  const gridEnd = addDays(startOfWeek(last), 6);
  const days = eachDay(gridStart, gridEnd);

  // 개인별 보기: 관리자만, 이 사업장 구성원(또는 경영진)으로 확인된 사람만 받는다
  const people = isManager ? await loadProjectPeople(supabase, project.id, { withExecutives: true }) : [];
  const person = isManager && uuidSchema.safeParse(params.person).success && people.some((p) => p.id === params.person) ? params.person! : "";
  const personLabel = person ? (people.find((p) => p.id === person)?.name ?? "") : "";
  /** 업무·개인 일정·작업일보를 볼 대상. 개인별 보기가 아니면 본인. */
  const subjectId = person || userId;
  const personal = view === "mine" || !!person;

  // 한 달 치가 1,000건을 넘어도 빠지지 않도록 나눠서 끝까지 읽는다 (정렬은 유일한 id 로 끝나야 한다)
  const [events, tasks, reports, processes] = await Promise.all([
    fetchAll<ScheduleEvent>((from, to) => {
      const query = supabase
        .from("schedule_events")
        .select("*")
        .eq("project_id", project.id)
        .lte("start_date", gridEnd)
        .gte("end_date", gridStart)
        .order("start_date")
        .order("id");
      return (personal ? query.eq("owner_id", subjectId) : query.or(`owner_id.is.null,owner_id.eq.${userId}`)).range(from, to).returns<ScheduleEvent[]>();
    }),
    fetchAll<Task>((from, to) => {
      const query = supabase
        .from("tasks")
        .select("*")
        .eq("project_id", project.id)
        .gte("due_date", gridStart)
        .lte("due_date", gridEnd)
        .order("due_date")
        .order("id");
      return (personal ? query.eq("assignee_id", subjectId) : query).range(from, to).returns<Task[]>();
    }),
    fetchAll<Pick<DailyReport, "id" | "work_date" | "status">>((from, to) =>
      supabase
        .from("daily_reports")
        .select("id, work_date, status")
        .eq("project_id", project.id)
        .eq("author_id", subjectId)
        // 다른 사람의 달력에서는 작성 중인 일보를 드러내지 않는다
        .in("status", subjectId === userId ? ["draft", "submitted", "approved", "revision_requested"] : ["submitted", "approved", "revision_requested"])
        .gte("work_date", gridStart)
        .lte("work_date", gridEnd)
        .order("work_date")
        .order("id")
        .range(from, to)
        .returns<Pick<DailyReport, "id" | "work_date" | "status">[]>(),
    ),
    supabase.from("processes").select("id, name").eq("project_id", project.id).order("sort_order"),
  ]);
  const eventList = events.data;
  const taskList = tasks.data;
  const loadFailed = !!(events.error || tasks.error || reports.error);
  const reportByDay = new Map(reports.data.map((r) => [r.work_date, r]));
  const processList = (processes.data ?? []) as { id: string; name: string }[];

  const personName = new Map(people.map((p) => [p.id, p.name]));
  const unknownIds = [...new Set(taskList.map((t) => t.assignee_id))].filter((id) => !personName.has(id));
  const { data: others } = await fetchByIds<{ id: string; full_name: string }>(unknownIds, (ids, from, to) =>
    supabase.from("profiles").select("id, full_name").in("id", ids).order("id").range(from, to),
  );
  for (const p of others) personName.set(p.id, p.full_name);
  const reportOwner = person ? `${personLabel}님 작업일보` : "내 작업일보";

  const eventsOn = (d: string) => eventList.filter((e) => e.start_date <= d && e.end_date >= d);
  const tasksOn = (d: string) => taskList.filter((t) => t.due_date === d);

  const link = (patch: Record<string, string | undefined>) => {
    const next: Record<string, string | undefined> = { month, view, day, person: person || undefined, ...patch };
    if (patch.month && !patch.day) next.day = undefined;
    const qs = Object.entries(next)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
      .join("&");
    return `/calendar?${qs}`;
  };
  const chip = (active: boolean) =>
    cn(
      "flex h-9 shrink-0 items-center rounded-full border px-3.5 text-sm font-medium",
      active ? "border-brand-700 bg-brand-700 text-white" : "border-gray-300 bg-white text-gray-700",
    );

  const dayEvents = eventsOn(day);
  const dayTasks = tasksOn(day);
  const dayReport = reportByDay.get(day);
  const canEdit = (e: ScheduleEvent) => isManager || e.owner_id === userId;

  return (
    <>
      <PageHeader
        title="캘린더"
        description={person ? `${personLabel}님의 개인 일정 · 업무 · 작업일보` : view === "all" ? "사업장 전체 일정" : "내 일정 · 내 업무 · 내 작업일보"}
        action={<EventDialog defaultDate={day} isManager={isManager} processes={processList} />}
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {isInternal && (
          <>
            <Link href={link({ view: "all", person: undefined })} className={chip(!person && view === "all")}>전체 일정</Link>
            <Link href={link({ view: "mine", person: undefined })} className={chip(!person && view === "mine")}>내 일정</Link>
            {isManager && (
              <PersonFilter
                id="calendar-person"
                label="구성원별 보기"
                param="person"
                basePath="/calendar"
                query={{ month, day, view: "all" }}
                value={person}
                people={people.map((p) => ({ id: p.id, label: p.active ? p.label : `${p.label} · 비활성` }))}
                allLabel="구성원별 보기"
                className="sm:w-56"
              />
            )}
            <span className="mx-1 hidden h-5 w-px bg-gray-300 sm:block" />
          </>
        )}
        <div className="flex items-center gap-2">
          <Link href={link({ month: addMonths(first, -1).slice(0, 7) })} className={chip(false)} aria-label="이전 달">‹</Link>
          <span className="text-[15px] font-bold text-gray-900" data-testid="calendar-month">{month.replace("-", "년 ")}월</span>
          <Link href={link({ month: addMonths(first, 1).slice(0, 7) })} className={chip(false)} aria-label="다음 달">›</Link>
          {month !== now.slice(0, 7) && (
            <Link href={link({ month: now.slice(0, 7), day: now })} className={chip(false)}>오늘</Link>
          )}
        </div>
      </div>

      {loadFailed && (
        <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-800">
          일정을 모두 불러오지 못했습니다. 새로고침 후 다시 확인해 주세요.
        </p>
      )}

      <Card className="overflow-hidden">
        <div className="grid grid-cols-7 border-b border-gray-200 bg-gray-50 text-center text-xs font-semibold text-gray-600">
          {WEEKDAYS.map((w, i) => (
            <div key={w} className={cn("py-2", i === 5 && "text-sky-700", i === 6 && "text-red-600")}>{w}</div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {days.map((d) => {
            const inMonth = d.startsWith(month);
            const es = eventsOn(d);
            const ts = tasksOn(d);
            const report = reportByDay.get(d);
            const entries = [
              ...es.map((e) => ({ key: e.id, label: e.title, tone: EVENT_TYPE[e.event_type].tone })),
              ...ts.map((t) => ({ key: t.id, label: `마감 · ${t.title}`, tone: (t.status === "done" ? "gray" : d < now ? "red" : "amber") as Tone })),
            ];
            const dow = dayOfWeek(d);
            return (
              <Link
                key={d}
                href={link({ day: d, month: d.slice(0, 7) })}
                scroll={false}
                aria-label={`${formatDate(d)} 일정 ${entries.length}건`}
                aria-current={d === day ? "date" : undefined}
                data-date={d}
                className={cn(
                  "relative flex min-h-16 min-w-0 flex-col border-b border-r border-gray-100 p-1 md:min-h-28 md:p-1.5 [&:nth-child(7n)]:border-r-0",
                  !inMonth && "bg-gray-50/70",
                  d === day && "bg-brand-50 ring-2 ring-inset ring-brand-500",
                )}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={cn(
                      "flex size-6 items-center justify-center rounded-full text-xs font-semibold",
                      d === now ? "bg-brand-700 text-white" : !inMonth ? "text-gray-400" : dow === 0 ? "text-red-600" : dow === 6 ? "text-sky-700" : "text-gray-800",
                    )}
                  >
                    {Number(d.slice(8))}
                  </span>
                  {report && (
                    <span
                      className={cn("size-2.5 rounded-full ring-2 ring-white", DOT[REPORT_STATUS[report.status].tone])}
                      title={`${reportOwner}: ${REPORT_STATUS[report.status].label}`}
                    />
                  )}
                </div>
                {/* 모바일: 점으로 표시 */}
                <div className="mt-1 flex flex-wrap gap-0.5 md:hidden">
                  {entries.slice(0, 4).map((e) => (
                    <span key={e.key} className={cn("size-1.5 rounded-full", DOT[e.tone])} />
                  ))}
                  {entries.length > 4 && <span className="text-[9px] leading-none text-gray-500">+{entries.length - 4}</span>}
                </div>
                {/* PC: 제목 표시 */}
                <div className="mt-1 hidden space-y-0.5 md:block">
                  {entries.slice(0, 3).map((e) => (
                    <span key={e.key} className={cn("block truncate rounded px-1 py-0.5 text-[11px] font-medium", CHIP[e.tone])}>
                      {e.label}
                    </span>
                  ))}
                  {entries.length > 3 && <span className="block px-1 text-[11px] text-gray-500">+{entries.length - 3}건</span>}
                </div>
              </Link>
            );
          })}
        </div>
      </Card>

      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
        <span data-testid="report-legend">{reportOwner}:</span>
        {(Object.keys(REPORT_STATUS) as (keyof typeof REPORT_STATUS)[]).map((s) => (
          <span key={s} className="inline-flex items-center gap-1">
            <span className={cn("size-2 rounded-full", DOT[REPORT_STATUS[s].tone])} />
            {REPORT_STATUS[s].label}
          </span>
        ))}
      </p>

      <Card className="mt-4" data-testid="agenda">
        <CardHeader
          title={formatDate(day)}
          description={`일정 ${dayEvents.length}건 · 업무 마감 ${dayTasks.length}건`}
          action={
            dayReport ? (
              <Link href={`/reports/${dayReport.id}`} className="flex items-center gap-1.5 text-sm font-medium text-brand-700">
                {reportOwner} <StatusBadge map={REPORT_STATUS} value={dayReport.status} />
              </Link>
            ) : person && person !== userId ? (
              day <= now ? <Badge tone="red">작업일보 미작성</Badge> : null
            ) : day <= now ? (
              <Button variant="secondary" size="sm" asChild>
                <Link href={`/reports/new?date=${day}`}>이 날짜 작업일보 작성</Link>
              </Button>
            ) : null
          }
        />
        <CardBody className="space-y-2">
          {dayEvents.length === 0 && dayTasks.length === 0 && <p className="text-sm text-gray-500">등록된 일정이 없습니다.</p>}
          {dayEvents.map((e) => (
            <div key={e.id} data-testid="agenda-event" className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge map={EVENT_TYPE} value={e.event_type} />
                  {e.owner_id && <Badge tone="gray">{e.owner_id === userId ? "개인" : personName.get(e.owner_id) ? `${personName.get(e.owner_id)} 개인 일정` : "구성원 개인 일정"}</Badge>}
                  <span className="text-xs text-gray-500">
                    {e.start_date === e.end_date ? formatShortDate(e.start_date) : `${formatShortDate(e.start_date)} ~ ${formatShortDate(e.end_date)}`}
                  </span>
                </div>
                <p className="mt-1 break-words text-[15px] font-semibold text-gray-900">{e.title}</p>
                {e.description && <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-gray-600">{e.description}</p>}
              </div>
              {canEdit(e) && <EventDialog event={e} defaultDate={day} isManager={isManager} processes={processList} />}
            </div>
          ))}
          {dayTasks.map((t) => (
            <Link key={t.id} href="/tasks" className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 hover:bg-gray-50">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={t.status !== "done" && day < now ? "red" : "amber"}>업무 마감</Badge>
                  <StatusBadge map={TASK_STATUS} value={t.status} />
                </div>
                <p className="mt-1 break-words text-[15px] font-semibold text-gray-900">{t.title}</p>
                <p className="mt-0.5 text-xs text-gray-500">{personName.get(t.assignee_id) ?? "-"} · 진행률 {t.progress}%</p>
              </div>
            </Link>
          ))}
        </CardBody>
      </Card>
    </>
  );
}
