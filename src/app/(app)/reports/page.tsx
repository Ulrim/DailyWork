import { ChevronRight, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthorFilter } from "@/components/reports/author-filter";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/misc";
import { REPORT_STATUS } from "@/lib/constants";
import { addMonths, endOfMonth, formatDate, formatMinutes, startOfMonth, today } from "@/lib/dates";
import { fetchAll } from "@/lib/paging";
import { requireProject } from "@/lib/session";
import type { DailyReport, ReportStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "작업일보" };

type Row = DailyReport & { report_items: { content: string }[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ scope?: string | string[]; month?: string | string[]; status?: string | string[]; author?: string | string[] }>;
}) {
  const session = await requireProject();
  const { supabase, project, userId, isInternal, isManager } = session;
  const raw = await searchParams;
  // 같은 이름의 값이 여러 번 오면(배열) 첫 값만 쓴다
  const param = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const scope = param(raw.scope) === "all" && isInternal ? "all" : "mine";
  // 01~12월만 받는다. 잘못된 값이면 이번 달을 보여 준다.
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(param(raw.month)) ? param(raw.month) : today().slice(0, 7);
  const status = (Object.keys(REPORT_STATUS) as ReportStatus[]).find((s) => s === param(raw.status));
  const first = startOfMonth(`${month}-01`);
  const last = endOfMonth(first);
  // 작성자별 보기는 관리자가 '전체'를 볼 때만 쓴다
  const canFilterAuthor = isManager && scope === "all";
  const requestedAuthor = canFilterAuthor && UUID.test(param(raw.author)) ? param(raw.author).toLowerCase() : undefined;

  // 이 달에 작업일보가 있는 작성자 (선택 목록용, RLS 가 볼 수 있는 범위로 제한한다)
  const { data: monthAuthors } = canFilterAuthor
    ? await supabase
        .from("daily_reports")
        .select("author_id")
        .eq("project_id", project.id)
        .gte("work_date", first)
        .lte("work_date", last)
    : { data: [] };
  const optionIds = [...new Set([...(monthAuthors ?? []).map((r) => r.author_id as string), ...(requestedAuthor ? [requestedAuthor] : [])])];
  const { data: optionProfiles } = optionIds.length
    ? await supabase.from("profiles").select("id, full_name").in("id", optionIds)
    : { data: [] };
  const authorOptions = (optionProfiles ?? [])
    .map((p) => ({ id: p.id as string, name: p.full_name as string }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
  // 볼 수 없는(존재하지 않는) 사용자는 조건에서 뺀다
  const author = requestedAuthor && authorOptions.some((a) => a.id === requestedAuthor) ? requestedAuthor : undefined;

  // 한 달 치가 1,000건을 넘어도 빠지지 않게 쪽 단위로 끝까지 읽는다
  const listed = await fetchAll<Row>((from, to) => {
    let query = supabase
      .from("daily_reports")
      .select("*, report_items(content)")
      .eq("project_id", project.id)
      .gte("work_date", first)
      .lte("work_date", last)
      .order("work_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id");
    if (scope === "mine") query = query.eq("author_id", userId);
    else if (author) query = query.eq("author_id", author);
    if (status) query = query.eq("status", status);
    return query.range(from, to).returns<Row[]>();
  });
  const reports = listed.data;
  const incomplete = listed.error !== null || listed.truncated;

  const name = new Map(authorOptions.map((a) => [a.id, a.name]));
  const missing = [...new Set(reports.map((r) => r.author_id))].filter((id) => !name.has(id));
  if (missing.length) {
    const { data: authors } = await supabase.from("profiles").select("id, full_name").in("id", missing);
    for (const a of authors ?? []) name.set(a.id as string, a.full_name as string);
  }

  const link = (patch: Record<string, string | undefined>) => {
    const next: Record<string, string | undefined> = { scope, month, status, author, ...patch };
    if (next.scope !== "all") next.author = undefined;
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v) qs.set(k, v);
    return `/reports?${qs}`;
  };
  const chip = (active: boolean) =>
    cn("flex h-9 items-center rounded-full border px-3.5 text-sm font-medium", active ? "border-brand-700 bg-brand-700 text-white" : "border-gray-300 bg-white text-gray-700");

  return (
    <>
      <PageHeader
        title="작업일보"
        action={
          <Button asChild>
            <Link href="/reports/new">
              <Plus /> 오늘 작업일보
            </Link>
          </Button>
        }
      />

      <div className="mb-3 space-y-2">
        {isInternal && (
          <div className="flex flex-wrap items-center gap-2">
            <Link href={link({ scope: "mine" })} className={chip(scope === "mine")}>내 작업일보</Link>
            <Link href={link({ scope: "all" })} className={chip(scope === "all")}>전체</Link>
            {canFilterAuthor && (authorOptions.length > 0 || author) && (
              <AuthorFilter
                authors={authorOptions}
                value={author ?? ""}
                hrefs={Object.fromEntries([["", link({ author: undefined })], ...authorOptions.map((a) => [a.id, link({ author: a.id })])])}
              />
            )}
          </div>
        )}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <Link href={link({ month: addMonths(first, -1).slice(0, 7) })} className={chip(false)} aria-label="이전 달">‹</Link>
          <span className="shrink-0 text-sm font-semibold text-gray-900">{month.replace("-", "년 ")}월</span>
          <Link href={link({ month: addMonths(first, 1).slice(0, 7) })} className={chip(false)} aria-label="다음 달">›</Link>
          <span className="mx-1 h-5 w-px shrink-0 bg-gray-300" />
          <Link href={link({ status: undefined })} className={cn(chip(!status), "shrink-0")}>전체 상태</Link>
          {(Object.keys(REPORT_STATUS) as ReportStatus[]).map((s) => (
            <Link key={s} href={link({ status: s })} className={cn(chip(status === s), "shrink-0")}>
              {REPORT_STATUS[s].label}
            </Link>
          ))}
        </div>
      </div>

      {incomplete && (
        <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
          목록을 끝까지 불러오지 못했습니다. 조건을 좁히거나 잠시 후 다시 시도해 주세요.
        </p>
      )}
      <Card>
        {reports.length === 0 ? (
          <EmptyState
            title="작업일보가 없습니다"
            description={author ? `${name.get(author) ?? "선택한 작성자"} 님의 조건에 맞는 작업일보가 없습니다.` : "조건에 맞는 작업일보가 없습니다."}
          />
        ) : (
          <ul className="divide-y divide-gray-100">
            {reports.map((report) => (
              <li key={report.id}>
                <Link href={`/reports/${report.id}`} className="flex items-center gap-3 px-4 py-3.5 hover:bg-gray-50 active:bg-gray-50">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-gray-900">{formatDate(report.work_date)}</span>
                      <StatusBadge map={REPORT_STATUS} value={report.status} />
                    </div>
                    <p className="mt-1 truncate text-sm text-gray-600">
                      {report.report_items.length > 0
                        ? `${report.report_items[0].content}${report.report_items.length > 1 ? ` 외 ${report.report_items.length - 1}건` : ""}`
                        : "작업내역 없음"}
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500">
                      {scope === "all" && `${name.get(report.author_id) ?? "-"} · `}
                      {formatMinutes(report.work_minutes)}
                    </p>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-gray-400" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
