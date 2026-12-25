"use client";

import { BellRing } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { remindUnsubmitted } from "@/app/(app)/reviews/actions";
import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/form";

/**
 * 미제출자에게 앱 알림을 보내는 버튼. 대상이 없으면 누를 수 없다.
 * 같은 화면에서 연달아 보내지 않도록 한 번 보낸 뒤에는 잠근다(날짜를 바꾸면 다시 열린다).
 */
export function RemindButton({ date, missing }: { date: string; missing: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  function send() {
    if (!confirm(`작업일보를 제출하지 않은 ${missing}명에게 알림을 보낼까요?`)) return;
    startTransition(async () => {
      const result = await remindUnsubmitted(date);
      if (!result.ok) {
        setNotice(null);
        return setError(result.error);
      }
      const notified = result.data?.notified ?? 0;
      setError(null);
      setSent(true);
      setNotice(notified > 0 ? `${notified}명에게 알림을 보냈습니다.` : "알림을 받을 미제출자가 없습니다.");
      router.refresh();
    });
  }

  return (
    <div className="space-y-2" data-testid="remind-unsubmitted">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button variant="secondary" className="w-full sm:w-auto" disabled={pending || sent || missing === 0} onClick={send}>
          <BellRing /> {pending ? "보내는 중…" : "미제출자에게 알림 보내기"}
        </Button>
        <p className="text-xs text-gray-500">
          {missing === 0 ? "알림을 보낼 미제출자가 없습니다." : `대상 ${missing}명 · 앱 알림으로 전달됩니다 (본인 제외).`}
        </p>
      </div>
      <FormError message={error} />
      <FormNotice message={notice} />
    </div>
  );
}
