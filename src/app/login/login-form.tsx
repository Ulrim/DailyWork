"use client";

import { unstable_rethrow } from "next/navigation";
import { useState, useSyncExternalStore, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, Input } from "@/components/ui/form";
import { createClient } from "@/lib/supabase/client";
import { firstIssue, loginSchema } from "@/lib/validation";
import { completeLogin } from "./actions";

const subscribe = () => () => {};

/** Supabase 인증 오류를 사용자에게 보여 줄 한국어 메시지로 바꾼다. */
function loginErrorMessage(error: { message?: string; status?: number; code?: string }): string {
  const message = error.message ?? "";
  if (error.status === 429 || /rate limit|too many/i.test(message) || error.code?.startsWith("over_")) {
    return "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.";
  }
  if (error.code === "user_banned" || /banned/i.test(message)) {
    return "사용이 중지된 계정입니다. 관리자에게 문의해 주세요.";
  }
  if (error.code === "invalid_credentials" || /invalid login credentials/i.test(message)) {
    return "이메일 또는 비밀번호가 올바르지 않습니다.";
  }
  if (error.code === "captcha_failed" || /captcha/i.test(message)) {
    return "보안 확인(CAPTCHA)을 통과하지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.";
  }
  if (!error.status || error.status >= 500) {
    return "서버에 연결하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.";
  }
  return "로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export function LoginForm({ notice }: { notice?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // 화면 스크립트가 준비되기 전에는 제출을 막는다 (준비 전 제출이 일반 폼 전송으로 처리되지 않게 한다)
  const ready = useSyncExternalStore(subscribe, () => true, () => false);

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = loginSchema.safeParse({ email: form.get("email"), password: form.get("password") });
    if (!parsed.success) return setError(firstIssue(parsed.error));

    startTransition(async () => {
      try {
        // 비밀번호 확인은 브라우저에서 Supabase 로 직접 보낸다. 인증 서버의 IP 기준 요청 제한이 실제 사용자 IP 에 적용된다.
        const { error: signInError } = await createClient().auth.signInWithPassword(parsed.data);
        if (signInError) return setError(loginErrorMessage(signInError));
        // 계정 상태(사용 중지 여부)를 서버에서 확인하고 이동한다
        const failure = await completeLogin();
        if (failure) setError(failure);
      } catch (cause) {
        // 서버 액션의 화면 이동(redirect)은 오류가 아니므로 그대로 통과시킨다
        unstable_rethrow(cause);
        console.error("[로그인 오류]", cause);
        setError("로그인 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.");
      }
    });
  }

  return (
    <form method="post" onSubmit={onSubmit} className="space-y-4">
      <Field label="이메일" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" inputMode="email" required autoFocus />
      </Field>
      <Field label="비밀번호" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <FormError message={error ?? notice} />
      <Button type="submit" size="lg" className="w-full" disabled={pending || !ready}>
        {pending ? "로그인 중…" : "로그인"}
      </Button>
    </form>
  );
}
