import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// 운영 배포(Vercel production)에서 필수 설정이 빠지면 빌드를 실패시켜, 요청 시점에야 드러나는 장애를 막는다.
if (process.env.VERCEL_ENV === "production") {
  const missing = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"].filter(
    (name) => !process.env[name],
  );
  if (missing.length > 0) {
    throw new Error(`운영 배포에 필요한 환경변수가 없습니다: ${missing.join(", ")} (docs/DEPLOYMENT.md 4번 참고)`);
  }
}

/**
 * Supabase 주소(사진·API·실시간 연결)를 CSP 허용 목록에 넣는다.
 * 로컬 개발(http://127.0.0.1:54321)과 운영(https://<ref>.supabase.co) 모두 설정값에서 그대로 읽는다.
 */
function supabaseSources(): { http: string[]; ws: string[] } {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return { http: [], ws: [] };
  try {
    const url = new URL(raw);
    const http = [url.origin];
    const ws = [`${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`];
    // 로컬 스택은 127.0.0.1 과 localhost 를 섞어 쓰는 일이 있어 둘 다 허용한다
    if ((url.hostname === "127.0.0.1" || url.hostname === "localhost") && url.protocol === "http:") {
      const other = url.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1";
      const port = url.port ? `:${url.port}` : "";
      http.push(`${url.protocol}//${other}${port}`);
      ws.push(`ws://${other}${port}`);
    }
    return { http, ws };
  } catch {
    return { http: [], ws: [] };
  }
}

function contentSecurityPolicy(): string {
  const supabase = supabaseSources();
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Next.js 가 넣는 인라인 스크립트 때문에 'unsafe-inline' 이 필요하다. eval 은 개발 모드(React 디버깅)에서만 허용한다.
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    // blob:/data: 는 업로드 전 사진 미리보기, Supabase 는 서명된 사진 주소
    "img-src": ["'self'", "data:", "blob:", ...supabase.http],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...supabase.http, ...supabase.ws, ...(isDev ? ["ws:"] : [])],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy() },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // 카메라는 현장 사진 촬영에만 쓴다. 마이크·위치 등은 사용하지 않는다.
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()" },
  // 사내 업무용 시스템이므로 검색엔진에 노출하지 않는다
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];

const nextConfig: NextConfig = {
  // 모든 화면이 로그인 사용자별 데이터이므로 요청 시점 렌더링만 사용한다.
  cacheComponents: false,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
