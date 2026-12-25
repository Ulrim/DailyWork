"use client";

import { RotateCw } from "lucide-react";
import { useEffect } from "react";
import { Button } from "./button";

/** 오류 화면 공통 내용. 원인·스택은 화면에 보여 주지 않고, 서버 로그와 대조할 오류 번호만 표시한다. */
export function ErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest =
    typeof error === "object" && error !== null && "digest" in error && typeof error.digest === "string" ? error.digest : null;

  return (
    <div className="flex flex-col items-center px-5 py-12 text-center">
      <h1 className="text-xl font-bold text-gray-900">화면을 불러오지 못했습니다</h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-gray-600">
        일시적인 문제이거나 통신 상태가 좋지 않을 수 있습니다. 잠시 후 다시 시도해 주세요. 계속되면 관리자에게 알려 주세요.
      </p>
      <div className="mt-6 flex w-full max-w-xs flex-col gap-2">
        <Button size="lg" onClick={() => retry()}>
          <RotateCw aria-hidden />
          다시 시도
        </Button>
        <Button asChild size="lg" variant="outline">
          {/* 오류 상태를 확실히 벗어나도록 전체 새로고침으로 이동한다 */}
          <a href="/dashboard">대시보드로 이동</a>
        </Button>
      </div>
      {digest && <p className="mt-5 text-xs text-gray-400">오류 번호 {digest}</p>}
    </div>
  );
}
