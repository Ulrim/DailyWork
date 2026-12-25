"use client";

import { createBrowserClient } from "@supabase/ssr";
import { supabaseEnv } from "./env";

/**
 * 브라우저용 클라이언트. 로그인(사용자 IP 기준 요청 제한이 적용되도록)과
 * 사진 업로드처럼 브라우저에서 직접 보내야 하는 작업에만 쓴다.
 */
export function createClient() {
  const { url, anonKey } = supabaseEnv();
  return createBrowserClient(url, anonKey);
}
