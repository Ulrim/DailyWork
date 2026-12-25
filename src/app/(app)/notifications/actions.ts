"use server";

import { revalidatePath } from "next/cache";
import { selectProject } from "@/app/(app)/actions";
import { toMessage } from "@/lib/errors";
import { getSession } from "@/lib/session";
import type { ActionResult } from "@/lib/types";
import { uuidSchema } from "@/lib/validation";

export async function markNotificationRead(id: string): Promise<ActionResult> {
  const { supabase, userId } = await getSession();
  if (!uuidSchema.safeParse(id).success) return { ok: false, error: "잘못된 요청입니다." };
  const { error } = await supabase.from("notifications").update({ is_read: true }).eq("id", id).eq("user_id", userId);
  if (error) return { ok: false, error: toMessage(error) };
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function markAllNotificationsRead(): Promise<ActionResult> {
  const { supabase, userId } = await getSession();
  const { error } = await supabase.from("notifications").update({ is_read: true }).eq("user_id", userId).eq("is_read", false);
  if (error) return { ok: false, error: toMessage(error) };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** 앱 내부 경로만 이동 대상으로 인정한다 (외부 주소·프로토콜 상대 주소 차단) */
function internalPath(link: string | null): string | null {
  if (!link || !link.startsWith("/") || link.startsWith("//") || link.includes("\\")) return null;
  return link;
}

/**
 * 알림을 연다: 읽음 처리하고, 알림이 다른 사업장의 것이면 현재 사업장을 그 사업장으로 바꾼 뒤
 * 이동할 경로를 돌려준다. 접근할 수 없는 사업장의 알림은 이동하지 않고 안내만 한다.
 */
export async function openNotification(
  id: string,
): Promise<ActionResult<{ link: string | null; switchedTo: string | null; notice: string | null }>> {
  const session = await getSession();
  const { supabase, userId } = session;
  if (!uuidSchema.safeParse(id).success) return { ok: false, error: "잘못된 요청입니다." };

  const { data: row, error: readError } = await supabase
    .from("notifications")
    .select("id, link, project_id, is_read")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle<{ id: string; link: string | null; project_id: string | null; is_read: boolean }>();
  if (readError) return { ok: false, error: toMessage(readError) };
  if (!row) return { ok: false, error: "알림을 찾을 수 없습니다." };

  if (!row.is_read) {
    const { error } = await supabase.from("notifications").update({ is_read: true }).eq("id", id).eq("user_id", userId);
    if (error) return { ok: false, error: toMessage(error) };
  }

  const link = internalPath(row.link);
  let switchedTo: string | null = null;
  if (link && row.project_id && row.project_id !== session.project?.id) {
    const target = session.projects.find((p) => p.id === row.project_id);
    if (!target) {
      revalidatePath("/", "layout");
      return {
        ok: true,
        data: { link: null, switchedTo: null, notice: "이 알림의 사업장에 더 이상 접근할 수 없어 해당 화면으로 이동하지 않았습니다." },
      };
    }
    // selectProject 가 접근 가능한 사업장인지 다시 확인하고 쿠키를 바꾼다
    await selectProject(target.id);
    switchedTo = target.name;
  }
  revalidatePath("/", "layout");
  return { ok: true, data: { link, switchedTo, notice: null } };
}
