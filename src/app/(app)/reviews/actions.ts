"use server";

import { revalidatePath } from "next/cache";
import { today } from "@/lib/dates";
import { toMessage } from "@/lib/errors";
import { requireProject } from "@/lib/session";
import type { ActionResult } from "@/lib/types";
import { dateSchema } from "@/lib/validation";

/**
 * 해당 날짜에 작업일보를 제출하지 않은 현장관리자·현장팀에게 앱 알림을 보낸다.
 * 대상 선정과 권한(관리자만)은 DB 함수 remind_unsubmitted 가 판단한다. 보낸 인원 수를 돌려준다.
 */
export async function remindUnsubmitted(date: string): Promise<ActionResult<{ notified: number }>> {
  const { supabase, project, isManager } = await requireProject();
  if (!isManager) return { ok: false, error: "미제출 알림은 관리자만 보낼 수 있습니다." };
  const parsed = dateSchema.safeParse(date);
  if (!parsed.success) return { ok: false, error: "날짜가 올바르지 않습니다." };
  if (parsed.data > today()) return { ok: false, error: "아직 지나지 않은 날짜에는 알림을 보낼 수 없습니다." };

  const { data, error } = await supabase.rpc("remind_unsubmitted", { p_project: project.id, p_date: parsed.data });
  if (error) return { ok: false, error: toMessage(error) };
  const notified = Number(data ?? 0);
  if (!Number.isFinite(notified)) return { ok: false, error: "알림 발송 결과를 확인하지 못했습니다." };
  revalidatePath("/", "layout");
  return { ok: true, data: { notified } };
}
