import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { ConfigError, supabaseEnv } from "@/lib/supabase/env";
import { PATHNAME_HEADER } from "@/lib/supabase/request";

/** 로그인 없이 열리는 경로. 세션 확인(인증 서버 호출) 없이 그대로 통과시킨다. */
const PUBLIC_PATHS = new Set(["/api/health", "/robots.txt", "/privacy"]);
const LOGIN_PATH = "/login";

// 세션 쿠키를 갱신하고, 비로그인 사용자를 로그인 화면으로 보낸다.
// 실제 권한 검증은 각 화면·서버 액션(getSession 의 getUser)과 DB(RLS)에서 다시 수행한다.
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 현재 경로를 요청 헤더로 전달한다 (비밀번호 변경 강제 화면 판별용). 쿠키가 갱신되면 그 값도 함께 전달된다.
  const forward = () => {
    const headers = new Headers(request.headers);
    headers.set(PATHNAME_HEADER, pathname);
    return NextResponse.next({ request: { headers } });
  };

  if (PUBLIC_PATHS.has(pathname)) return forward();

  let env: ReturnType<typeof supabaseEnv>;
  try {
    env = supabaseEnv();
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : "서버 설정 오류가 발생했습니다.";
    console.error("[설정 오류]", message);
    return new NextResponse(message, { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  let response = forward();
  const supabase = createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = forward();
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // getClaims 는 만료가 임박한 세션을 먼저 갱신한 뒤(쿠키 재발급) 토큰을 검증한다.
  // 비대칭 서명 키(JWT Signing Keys)를 쓰는 프로젝트에서는 인증 서버를 호출하지 않고 로컬에서 검증하고,
  // 기존 대칭 키(HS256) 프로젝트에서는 내부적으로 getUser 와 같은 호출로 검증한다.
  // 여기서는 "로그인 여부"만 보며, 세션 폐기·계정 중지 여부는 getSession() 의 getUser 가 최종 확인한다.
  let userId: string | undefined;
  try {
    const { data } = await supabase.auth.getClaims();
    userId = data?.claims?.sub;
  } catch (error) {
    // 검증 자체가 실패하면(키 조회 실패 등) 로그인하지 않은 것으로 처리한다
    console.error("[세션 확인 오류]", error instanceof Error ? error.message : error);
  }
  // 로그인 화면은 누구나 열 수 있다. 이미 로그인한 사용자를 업무 화면으로 보내는 일은 로그인 화면이 직접 한다
  // (여기서 보내면, 폐기된 세션의 토큰이 아직 만료 전일 때 로그인 화면과 업무 화면 사이를 계속 오가게 된다).
  if (!userId && pathname !== LOGIN_PATH) {
    const url = request.nextUrl.clone();
    url.pathname = LOGIN_PATH;
    url.search = "";
    const redirect = NextResponse.redirect(url);
    // 갱신 실패로 지워진 세션 쿠키가 있으면 그 결과도 함께 전달한다
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icons/|.*\\.(?:svg|png|jpg|jpeg|webp|ico)$).*)"],
};
