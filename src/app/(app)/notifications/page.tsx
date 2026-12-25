import type { Metadata } from "next";
import { NotificationList } from "@/components/notifications/notification-list";
import { PageHeader } from "@/components/ui/misc";
import { formatDateTime } from "@/lib/dates";
import { getSession } from "@/lib/session";
import type { Notification } from "@/lib/types";

const LIMIT = 100;
type Row = Notification & { project_id: string | null };

export const metadata: Metadata = { title: "알림" };

function relative(value: string, now: number): string {
  const minutes = Math.floor((now - new Date(value).getTime()) / 60000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}시간 전`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / (60 * 24))}일 전`;
  return formatDateTime(value);
}

export default async function NotificationsPage() {
  const { supabase, userId, projects, project } = await getSession();
  const [{ data, error }, unreadRes] = await Promise.all([
    supabase
      .from("notifications")
      .select("id, type, title, body, link, is_read, created_at, project_id")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .order("id")
      // 한 건을 더 읽어 목록이 잘렸는지 확인한다
      .limit(LIMIT + 1)
      .returns<Row[]>(),
    // 읽지 않은 알림 수는 목록 길이가 아니라 실제 건수로 보여 준다
    supabase.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("is_read", false),
  ]);
  const rows = (data ?? []).slice(0, LIMIT);
  const truncated = (data ?? []).length > LIMIT;
  // 사업장이 둘 이상인 사용자에게만 어느 사업장의 알림인지 보여 준다
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const showProject = projects.length > 1;
  // eslint-disable-next-line react-hooks/purity -- 서버에서 요청마다 한 번 계산하는 기준 시각
  const now = Date.now();

  return (
    <>
      <PageHeader title="알림" description={truncated ? `최근 ${LIMIT}건만 표시합니다.` : "업무 배정과 작업일보 검토 결과를 알려 드립니다."} />
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-800">
          알림을 불러오지 못했습니다. 새로고침 후 다시 확인해 주세요.
        </p>
      )}
      <NotificationList
        unreadTotal={unreadRes.count ?? rows.filter((n) => !n.is_read).length}
        items={rows.map((n) => ({
          id: n.id,
          type: n.type,
          project: showProject && n.project_id ? (projectName.get(n.project_id) ?? null) : null,
          otherProject: !!n.project_id && n.project_id !== project?.id,
          title: n.title,
          body: n.body,
          link: n.link,
          is_read: n.is_read,
          when: relative(n.created_at, now),
          at: formatDateTime(n.created_at),
        }))}
      />
    </>
  );
}
