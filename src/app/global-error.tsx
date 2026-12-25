"use client";

import { useEffect } from "react";

// 최상위 레이아웃 자체가 실패했을 때의 화면. 전역 스타일이 적용되지 않으므로 인라인 스타일만 쓴다.
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const button = {
    display: "block",
    width: "100%",
    height: 48,
    borderRadius: 8,
    fontSize: 16,
    fontWeight: 600,
    cursor: "pointer",
    boxSizing: "border-box",
    lineHeight: "46px",
    textAlign: "center",
    textDecoration: "none",
  } as const;

  return (
    <html lang="ko">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#f5f6f5",
          color: "#1f2937",
          fontFamily: '-apple-system, BlinkMacSystemFont, system-ui, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif',
        }}
      >
        <title>오류 | CULIVER 현장관리</title>
        <main style={{ width: "100%", maxWidth: 360, padding: 20, textAlign: "center" }}>
          <h1 style={{ fontSize: 20, margin: 0 }}>화면을 불러오지 못했습니다</h1>
          <p style={{ fontSize: 14, lineHeight: 1.6, color: "#4b5563", margin: "8px 0 24px" }}>
            일시적인 문제일 수 있습니다. 잠시 후 다시 시도해 주세요. 계속되면 관리자에게 알려 주세요.
          </p>
          <button type="button" onClick={() => retry()} style={{ ...button, border: 0, background: "#215140", color: "#fff" }}>
            다시 시도
          </button>
          <a href="/dashboard" style={{ ...button, marginTop: 8, border: "1px solid #d1d5db", background: "#fff", color: "#1f2937" }}>
            대시보드로 이동
          </a>
        </main>
      </body>
    </html>
  );
}
