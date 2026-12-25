"use client";

import { CheckCheck, ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { markAllNotificationsRead, openNotification } from "@/app/(app)/notifications/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/form";
import { EmptyState } from "@/components/ui/misc";
import type { Tone } from "@/lib/constants";
import { cn } from "@/lib/utils";

/** 알림 종류별 표시. 모르는 종류는 꼬리표 없이 제목만 보여 준다. */
const TYPE_LABEL: Record<string, { label: string; tone: Tone }> = {
  task_assigned: { label: "업무 배정", tone: "blue" },
  report_submitted: { label: "검토 요청", tone: "blue" },
  report_approved: { label: "승인", tone: "green" },
  report_revision_requested: { label: "보완 요청", tone: "amber" },
  change_requested: { label: "수정 요청", tone: "amber" },
  change_approved: { label: "수정 요청 승인", tone: "green" },
  change_rejected: { label: "수정 요청 반려", tone: "red" },
  report_reminder: { label: "제출 알림", tone: "amber" },
};

export interface NotificationView {
  id: string;
  type: string;
  /** 사업장이 둘 이상인 사용자에게만 채워지는 사업장 이름 */
  project: string | null;
  /** 현재 선택한 사업장이 아닌 다른 사업장의 알림 */
  otherProject: boolean;
  title: string;
  body: string | null;
  link: string | null;
  is_read: boolean;
  /** 서버에서 만든 표시용 시각 (예: 5분 전) */
  when: string;
  at: string;
}

export function NotificationList({ items, unreadTotal }: { items: NotificationView[]; unreadTotal?: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const unread = unreadTotal ?? items.filter((n) => !n.is_read).length;

  function open(item: NotificationView) {
    startTransition(async () => {
      // 서버에서 읽음 처리하고, 다른 사업장의 알림이면 사업장을 바꾼 뒤 이동할 경로를 받는다
      const result = await openNotification(item.id);
      if (!result.ok) {
        setNotice(null);
        return setError(result.error);
      }
      setError(null);
      setNotice(result.data?.notice ?? null);
      const link = result.data?.link;
      // 내부 경로만 이동한다 (서버에서도 같은 검사를 한다)
      if (link && link.startsWith("/") && !link.startsWith("//")) router.push(link);
      else router.refresh();
    });
  }

  function readAll() {
    startTransition(async () => {
      const result = await markAllNotificationsRead();
      if (!result.ok) return setError(result.error);
      setError(null);
      setNotice(null);
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-gray-600" data-testid="unread-summary">
          읽지 않은 알림 <strong className="text-gray-900">{unread}</strong>건
        </p>
        <Button variant="outline" size="sm" disabled={pending || unread === 0} onClick={readAll}>
          <CheckCheck /> 모두 읽음
        </Button>
      </div>
      <FormError message={error} />
      <FormNotice message={notice} />
      <Card>
        {items.length === 0 ? (
          <EmptyState title="알림이 없습니다" description="업무 배정, 작업일보 검토 결과 등이 여기에 표시됩니다." />
        ) : (
          <ul className="divide-y divide-gray-100">
            {items.map((item) => {
              const kind = TYPE_LABEL[item.type];
              return (
              <li key={item.id} data-testid="notification-item" data-type={item.type}>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => open(item)}
                  data-read={item.is_read}
                  className={cn(
                    "flex w-full items-start gap-3 px-4 py-3.5 text-left hover:bg-gray-50 active:bg-gray-50",
                    !item.is_read && "bg-brand-50/60",
                  )}
                >
                  <span
                    className={cn("mt-1.5 size-2 shrink-0 rounded-full", item.is_read ? "bg-gray-300" : "bg-red-500")}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    {(kind || item.project) && (
                      <span className="mb-1 flex flex-wrap items-center gap-1.5">
                        {kind && <Badge tone={kind.tone}>{kind.label}</Badge>}
                        {item.project && (
                          <Badge tone={item.otherProject ? "purple" : "gray"} className="max-w-full truncate">
                            {item.project}
                            {item.otherProject && <span className="sr-only"> (다른 사업장, 열면 이 사업장으로 전환됩니다)</span>}
                          </Badge>
                        )}
                      </span>
                    )}
                    <span className={cn("block text-[15px] text-gray-900", item.is_read ? "font-medium" : "font-semibold")}>
                      {item.title}
                      {!item.is_read && <span className="sr-only"> (읽지 않음)</span>}
                    </span>
                    {item.body && <span className="mt-0.5 block break-words text-sm text-gray-600">{item.body}</span>}
                    <span className="mt-1 block text-xs text-gray-500" title={item.at}>
                      {item.when}
                    </span>
                  </span>
                  {item.link && <ChevronRight className="mt-1 size-4 shrink-0 text-gray-400" aria-hidden />}
                </button>
              </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
