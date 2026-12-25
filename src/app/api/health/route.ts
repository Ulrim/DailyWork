import { NextResponse, type NextRequest } from "next/server";
import { supabaseEnv } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };
let cached: { at: number; ok: boolean } | null = null;

/**
 * 상태 확인용 주소 (외부 모니터링·장애 점검).
 *   GET /api/health         앱 서버가 응답하는지만 확인한다. DB 에 접속하지 않는다.
 *   GET /api/health?deep=1  Supabase 까지 닿는지 익명 권한으로 가볍게 확인한다.
 * 응답에는 상태만 담고 주소·오류 내용 같은 내부 정보는 넣지 않는다.
 */
export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get("deep") !== "1") {
    return NextResponse.json({ status: "ok" }, { headers: NO_STORE });
  }
  // 공개 주소이므로 호출이 몰려도 Supabase 로는 30초에 한 번만 나간다
  const now = Date.now();
  if (!cached || now - cached.at > 30_000) cached = { at: now, ok: await supabaseReachable() };
  const reachable = cached.ok;
  return NextResponse.json(
    { status: reachable ? "ok" : "unavailable", database: reachable ? "ok" : "unavailable" },
    { status: reachable ? 200 : 503, headers: NO_STORE },
  );
}

/** 익명 키로 PostgREST 루트(OpenAPI 설명)에 접속해 본다. 데이터는 읽지 않는다. */
async function supabaseReachable(): Promise<boolean> {
  try {
    const { url, anonKey } = supabaseEnv();
    // 새 형식 키(sb_publishable_…)는 JWT 가 아니므로 apikey 헤더로만 보낸다
    const headers: Record<string, string> = { apikey: anonKey };
    if (!anonKey.startsWith("sb_")) headers.Authorization = `Bearer ${anonKey}`;
    const response = await fetch(new URL("/rest/v1/", url), {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    // 키가 잘못되면 401/403 이 오므로 그것도 비정상으로 본다
    return response.ok;
  } catch {
    console.error("[health] Supabase 연결 확인 실패");
    return false;
  }
}
