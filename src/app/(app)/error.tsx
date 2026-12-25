"use client";

import { Card } from "@/components/ui/card";
import { ErrorView } from "@/components/ui/error-view";

/** 로그인 후 화면의 오류. 사이드바·상단바·하단 메뉴는 그대로 남는다. */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <Card className="mx-auto mt-4 max-w-lg">
      <ErrorView error={error} retry={retry} />
    </Card>
  );
}
