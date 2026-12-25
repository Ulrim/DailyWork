import type { MetadataRoute } from "next";

/** 사내 업무용 시스템이므로 모든 검색 로봇의 수집을 막는다. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}
