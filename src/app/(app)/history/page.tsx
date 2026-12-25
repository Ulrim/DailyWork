import type { Metadata } from "next";
import Link from "next/link";
import { ACTION_LABEL, FIELD_LABEL, HIDDEN_FIELDS, PERSON_FIELDS, TABLE_LABEL, enumLabel } from "@/components/history/labels";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { EmptyState, PageHeader } from "@/components/ui/misc";
import { formatDateTime, isDateString } from "@/lib/dates";
import { isRangeEnd } from "@/lib/paging";
import { requireManager } from "@/lib/session";

export const metadata: Metadata = { title: "변경 이력" };

const PAGE_SIZE = 50;
/** 주소로 지정할 수 있는 마지막 쪽. 너무 깊은 OFFSET 조회로 DB 에 부담을 주지 않도록 막는다. */
const MAX_PAGE = 2000;

interface AuditLog {
  id: number;
  project_id: string | null;
  table_name: string;
  record_id: string | null;
  action: "INSERT" | "UPDATE" | "DELETE";
  actor_id: string | null;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  changed_fields: string[] | null;
  created_at: string;
}

type Params = { table?: string; action?: string; from?: string; to?: string; page?: string; global?: string };

export default async function HistoryPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireManager();
  const { supabase, project, isExecutive } = session;
  const params = await searchParams;
  const table = params.table && TABLE_LABEL[params.table] ? params.table : "";
  const action = params.action && ACTION_LABEL[params.action] ? params.action : "";
  const from = isDateString(params.from) ? params.from : "";
  const to = isDateString(params.to) ? params.to : "";
  const includeGlobal = isExecutive && params.global === "1";
  const page = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1));

  // 전체 건수(count: exact)는 이력이 쌓이면 제한 시간을 넘기므로 세지 않는다.
  // 한 건을 더 읽어 다음 쪽이 있는지만 확인한다.
  let query = supabase.from("audit_logs").select("*");
  query = includeGlobal ? query.or(`project_id.eq.${project.id},project_id.is.null`) : query.eq("project_id", project.id);
  if (table) query = query.eq("table_name", table);
  if (action) query = query.eq("action", action);
  if (from) query = query.gte("created_at", `${from}T00:00:00+09:00`);
  if (to) query = query.lte("created_at", `${to}T23:59:59.999+09:00`);
  const { data, error: queryError } = await query
    .order("id", { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    .returns<AuditLog[]>();
  // 마지막 쪽을 지난 주소로 들어온 경우는 오류가 아니라 빈 쪽으로 본다
  const error = page > 1 && isRangeEnd(queryError) ? null : queryError;
  if (error) console.error("[변경 이력 조회 오류]", error.code, error.message);
  const fetched = data ?? [];
  const hasNext = fetched.length > PAGE_SIZE && page < MAX_PAGE;
  const logs = fetched.slice(0, PAGE_SIZE);

  // 식별자를 이름으로 바꾸기 위한 조회
  const personIds = new Set<string>();
  const processIds = new Set<string>();
  const taskIds = new Set<string>();
  for (const log of logs) {
    if (log.actor_id) personIds.add(log.actor_id);
    for (const row of [log.old_data, log.new_data]) {
      if (!row) continue;
      for (const field of PERSON_FIELDS) if (typeof row[field] === "string") personIds.add(row[field] as string);
      if (typeof row.process_id === "string") processIds.add(row.process_id);
      if (typeof row.task_id === "string") taskIds.add(row.task_id);
    }
  }
  const [people, processes, tasks] = await Promise.all([
    personIds.size ? supabase.from("profiles").select("id, full_name").in("id", [...personIds]) : null,
    processIds.size ? supabase.from("processes").select("id, name").in("id", [...processIds]) : null,
    taskIds.size ? supabase.from("tasks").select("id, title").in("id", [...taskIds]) : null,
  ]);
  const personName = new Map((people?.data ?? []).map((p) => [p.id as string, p.full_name as string]));
  const processName = new Map((processes?.data ?? []).map((p) => [p.id as string, p.name as string]));
  const taskTitle = new Map((tasks?.data ?? []).map((t) => [t.id as string, t.title as string]));

  function show(tableName: string, field: string, value: unknown): string {
    if (value === null || value === undefined || value === "") return "없음";
    if (typeof value === "boolean") return value ? "예" : "아니오";
    if (typeof value === "string") {
      if (PERSON_FIELDS.has(field)) return personName.get(value) ?? "(알 수 없는 사용자)";
      if (field === "process_id") return processName.get(value) ?? "(삭제된 공정)";
      if (field === "task_id") return taskTitle.get(value) ?? "(삭제된 업무)";
      const label = enumLabel(tableName, field, value);
      if (label) return label;
      if (field.endsWith("_at")) return formatDateTime(value);
      if (/^\d{2}:\d{2}:\d{2}/.test(value)) return value.slice(0, 5);
      return value.length > 120 ? `${value.slice(0, 120)}…` : value;
    }
    if (typeof value === "object") return "(상세 데이터)";
    return String(value);
  }

  function subject(log: AuditLog): string {
    const row = log.new_data ?? log.old_data ?? {};
    if (log.table_name === "daily_reports") {
      const author = typeof row.author_id === "string" ? personName.get(row.author_id) : null;
      return `${row.work_date ?? ""} ${author ?? ""}`.trim();
    }
    if (log.table_name === "project_members") {
      return typeof row.user_id === "string" ? (personName.get(row.user_id) ?? "") : "";
    }
    if (log.table_name === "consolidated_reports") return String(row.report_date ?? "");
    for (const key of ["title", "name", "full_name", "content", "reason", "caption"]) {
      const v = row[key];
      if (typeof v === "string" && v) return v.length > 60 ? `${v.slice(0, 60)}…` : v;
    }
    return "";
  }

  function reportLink(log: AuditLog): string | null {
    if (log.action === "DELETE" && log.table_name === "daily_reports") return null;
    if (log.table_name === "daily_reports" && log.record_id) return `/reports/${log.record_id}`;
    const reportId = (log.new_data ?? log.old_data)?.report_id;
    return typeof reportId === "string" ? `/reports/${reportId}` : null;
  }

  const href = (patch: Partial<Params>) => {
    const next: Params = { table, action, from, to, global: includeGlobal ? "1" : "", page: "1", ...patch };
    const qs = Object.entries(next)
      .filter(([k, v]) => v && !(k === "page" && v === "1"))
      .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
      .join("&");
    return qs ? `/history?${qs}` : "/history";
  };

  return (
    <>
      <PageHeader title="변경 이력" description={`${project.name} · 데이터 등록·수정·삭제 및 승인 기록`} />

      <Card className="mb-4">
        <CardBody>
          <form method="get" action="/history" className="grid grid-cols-2 gap-3 md:grid-cols-6 md:items-end">
            <Field label="대상" htmlFor="table">
              <Select id="table" name="table" defaultValue={table}>
                <option value="">전체</option>
                {Object.entries(TABLE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </Select>
            </Field>
            <Field label="구분" htmlFor="action">
              <Select id="action" name="action" defaultValue={action}>
                <option value="">전체</option>
                {Object.entries(ACTION_LABEL).map(([value, { label }]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </Select>
            </Field>
            <Field label="시작일" htmlFor="from">
              <Input id="from" name="from" type="date" defaultValue={from} />
            </Field>
            <Field label="종료일" htmlFor="to">
              <Input id="to" name="to" type="date" defaultValue={to} />
            </Field>
            {isExecutive ? (
              <label className="col-span-2 flex h-11 items-center gap-2 text-sm text-gray-700 md:col-span-1 md:h-10">
                <input type="checkbox" name="global" value="1" defaultChecked={includeGlobal} className="size-5 accent-brand-700" />
                계정 변경 포함
              </label>
            ) : (
              <span className="hidden md:block" />
            )}
            <div className="col-span-2 flex gap-2 md:col-span-1">
              <Button type="submit" className="flex-1">조회</Button>
              <Button variant="outline" asChild>
                <Link href="/history">초기화</Link>
              </Button>
            </div>
          </form>
        </CardBody>
      </Card>

      <Card>
        {error ? (
          // 조회 실패를 '이력 없음'으로 보여 주면 기록이 사라진 것처럼 보인다
          <div className="px-4 py-10 text-center" role="alert" data-testid="history-error">
            <p className="text-sm font-medium text-red-700">변경 이력을 불러오지 못했습니다.</p>
            <p className="mt-1 text-sm text-gray-500">기간이나 대상을 좁혀 다시 조회해 주세요. 계속되면 관리자에게 문의해 주세요.</p>
          </div>
        ) : logs.length === 0 ? (
          <EmptyState
            title="변경 이력이 없습니다"
            description={page > 1 ? "이 쪽에는 기록이 없습니다. 이전 쪽으로 돌아가 주세요." : "조건에 맞는 기록이 없습니다."}
          />
        ) : (
          <ul className="divide-y divide-gray-100" data-testid="history-list">
            {logs.map((log) => {
              const link = reportLink(log);
              const title = subject(log);
              const fields = (log.changed_fields ?? []).filter((f) => !HIDDEN_FIELDS.has(f));
              return (
                <li key={log.id} className="px-4 py-3.5" data-table={log.table_name} data-action={log.action}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusBadge map={ACTION_LABEL} value={log.action} />
                    <Badge>{TABLE_LABEL[log.table_name] ?? log.table_name}</Badge>
                    {title && <span className="min-w-0 break-words text-[15px] font-medium text-gray-900">{title}</span>}
                    {link && (
                      <Link href={link} className="text-sm font-semibold text-brand-700 underline underline-offset-2">
                        작업일보 보기
                      </Link>
                    )}
                  </div>
                  {log.action === "UPDATE" && fields.length > 0 && (
                    <dl className="mt-2 space-y-1 rounded-lg bg-gray-50 px-3 py-2 text-sm">
                      {fields.map((field) => (
                        <div key={field} className="flex flex-col gap-0.5 md:flex-row md:gap-3">
                          <dt className="shrink-0 text-gray-500 md:w-36">{FIELD_LABEL[field] ?? field}</dt>
                          <dd className="min-w-0 break-words text-gray-900">
                            <span className="text-gray-500 line-through decoration-gray-400">{show(log.table_name, field, log.old_data?.[field])}</span>
                            <span className="mx-1.5 text-gray-400" aria-label="에서">→</span>
                            <span className="font-medium">{show(log.table_name, field, log.new_data?.[field])}</span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  <p className="mt-1.5 text-xs text-gray-500">
                    {formatDateTime(log.created_at)} · {log.actor_id ? (personName.get(log.actor_id) ?? "(알 수 없는 사용자)") : "시스템"}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {(page > 1 || hasNext) && (
        <nav className="mt-4 flex items-center justify-center gap-3" aria-label="페이지">
          {page > 1 ? (
            <Button variant="outline" size="sm" asChild>
              <Link href={href({ page: String(page - 1) })}>이전</Link>
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled>이전</Button>
          )}
          <span className="text-sm text-gray-700" data-testid="history-page">
            {page}쪽 · {PAGE_SIZE}건씩
          </span>
          {hasNext ? (
            <Button variant="outline" size="sm" asChild>
              <Link href={href({ page: String(page + 1) })}>다음</Link>
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled>다음</Button>
          )}
        </nav>
      )}
    </>
  );
}
