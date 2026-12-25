"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PHOTO_BUCKET } from "@/lib/constants";
import { toMessage } from "@/lib/errors";
import { PHOTO_URL_TTL } from "@/lib/reports";
import { requireProject } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ActionResult } from "@/lib/types";
import {
  commentSchema, firstIssue, reportItemSchema, reportSchema, requiredCommentSchema, uuidSchema,
} from "@/lib/validation";

const saveSchema = reportSchema.and(
  z.object({ items: z.array(reportItemSchema.and(z.object({ id: uuidSchema.nullish() }))) }),
);
export type SaveReportInput = z.input<typeof saveSchema>;

function refresh(reportId?: string) {
  revalidatePath("/reports");
  revalidatePath("/reviews");
  revalidatePath("/dashboard");
  if (reportId) revalidatePath(`/reports/${reportId}`);
}

const PROJECT_CHANGED = "선택한 사업장이 바뀌었습니다. 입력한 내용은 이 화면에 그대로 있으니, 상단에서 원래 사업장을 다시 선택하거나 작업일보 화면을 다시 열어 주세요.";
const EDITABLE: readonly string[] = ["draft", "revision_requested"];
const REPORT_DATE_KEY = "daily_reports_project_id_author_id_work_date_key";

export interface SaveReportResult {
  id: string;
  itemIds: string[];
  submitted: boolean;
  /** 저장은 되었지만 제출하지 못했을 때의 안내. 이 경우에도 id 는 유효하다. */
  warning?: string;
}

/**
 * 작업일보 저장(임시저장). submit 이 true 이면 저장 후 바로 제출한다.
 *
 * - projectId: 화면을 열 때의 사업장. 지금 선택된 사업장과 다르면 저장하지 않는다.
 * - createdAfter: 새 작업일보 화면을 연 시각. 저장 응답을 받지 못한 채 다시 저장해
 *   '하루 1건' 제약에 걸리면, 그 뒤에 만들어진 본인의 작성중 작업일보를 이어서 수정한다.
 */
export async function saveReport(
  projectId: string,
  reportId: string | null,
  input: SaveReportInput,
  submit: boolean,
  createdAfter?: string | null,
): Promise<ActionResult<SaveReportResult>> {
  const { supabase, project, userId } = await requireProject();
  if (projectId !== project.id) return { ok: false, error: PROJECT_CHANGED };
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  if (reportId && !uuidSchema.safeParse(reportId).success) return { ok: false, error: "잘못된 요청입니다." };
  if (submit && parsed.data.items.length === 0) {
    return { ok: false, error: "작업내역을 1건 이상 입력해야 제출할 수 있습니다." };
  }

  if (reportId) {
    // save_report 의 수정은 p_project 를 보지 않으므로 다른 사업장의 작업일보가 아닌지 먼저 확인한다
    const { data: target, error: targetError } = await supabase
      .from("daily_reports")
      .select("project_id")
      .eq("id", reportId)
      .maybeSingle();
    if (targetError) return { ok: false, error: toMessage(targetError) };
    if (!target) return { ok: false, error: "작업일보를 찾을 수 없습니다. 삭제되었거나 권한이 없습니다." };
    if (target.project_id !== project.id) return { ok: false, error: PROJECT_CHANGED };
  }

  const save = (target: string | null) =>
    supabase.rpc("save_report", { p_project: project.id, p_report: target, p_data: parsed.data });

  let { data: id, error } = await save(reportId);
  if (error && !reportId && error.code === "23505" && (error.message ?? "").includes(REPORT_DATE_KEY)) {
    // 같은 날짜의 작업일보가 이미 있다. 앞선 저장이 실제로는 반영된 경우(응답 유실, 사진 자동 저장과의 경합)라면 이어서 수정한다.
    const { data: existing } = await supabase
      .from("daily_reports")
      .select("id, status, created_at")
      .eq("project_id", project.id)
      .eq("author_id", userId)
      .eq("work_date", parsed.data.work_date)
      .maybeSingle();
    if (!existing) return { ok: false, error: toMessage(error) };
    if (!EDITABLE.includes(existing.status as string)) {
      return { ok: false, error: "해당 날짜의 작업일보를 이미 제출했습니다. 작업일보 목록에서 확인해 주세요." };
    }
    // 이 화면을 열기 전부터 있던 작업일보는 덮어쓰지 않는다 (작업일을 바꿔 다른 날의 작성중 일보와 겹친 경우)
    const openedAt = createdAfter ? Date.parse(createdAfter) : Number.NaN;
    const createdAt = Date.parse(existing.created_at as string);
    if (Number.isNaN(openedAt) || Number.isNaN(createdAt) || createdAt < openedAt - 60_000) {
      return {
        ok: false,
        error: "해당 날짜에 작성 중인 작업일보가 이미 있습니다. 작업일보 목록에서 그 작업일보를 열어 수정해 주세요.",
      };
    }
    ({ data: id, error } = await save(existing.id as string));
  }
  if (error) return { ok: false, error: toMessage(error) };

  const { data: items } = await supabase.from("report_items").select("id").eq("report_id", id).order("sort_order");
  const result: SaveReportResult = { id: id as string, itemIds: (items ?? []).map((i) => i.id as string), submitted: false };

  if (submit) {
    const { error: submitError } = await supabase.rpc("submit_report", { p_report: id });
    if (submitError) {
      // 저장은 끝났으므로 id 를 돌려주어 화면이 같은 작업일보를 계속 수정하게 한다
      result.warning = `임시저장은 되었지만 제출하지 못했습니다. ${toMessage(submitError)}`;
    } else {
      result.submitted = true;
    }
  }
  // 임시저장에서는 화면을 다시 그리게 하지 않는다. revalidatePath 를 부르면 지금 열린 화면이 새로 렌더링되는데,
  // /reports/new 는 저장된 작업일보가 있으면 수정 화면으로 이동시키므로 작성 중인 화면(진행 중인 사진 업로드 포함)이 끊긴다.
  // 모든 화면이 요청 시점 렌더링이라 다른 화면은 다음 방문 때 최신 내용을 읽는다.
  if (result.submitted) refresh(result.id);
  return { ok: true, data: result };
}

export async function submitReport(reportId: string): Promise<ActionResult> {
  const { supabase } = await requireProject();
  if (!uuidSchema.safeParse(reportId).success) return { ok: false, error: "잘못된 요청입니다." };
  const { error } = await supabase.rpc("submit_report", { p_report: reportId });
  if (error) return { ok: false, error: toMessage(error) };
  refresh(reportId);
  return { ok: true };
}

export async function deleteReport(reportId: string): Promise<ActionResult> {
  const { supabase } = await requireProject();
  if (!uuidSchema.safeParse(reportId).success) return { ok: false, error: "잘못된 요청입니다." };
  const { data: photos } = await supabase.from("report_photos").select("storage_path").eq("report_id", reportId);

  // 행을 먼저 지운다. 작성중인 본인 작업일보가 아니면(RLS) 아무것도 지워지지 않고, 사진 파일도 건드리지 않는다.
  const { data, error } = await supabase.from("daily_reports").delete().eq("id", reportId).select("id, project_id");
  if (error) return { ok: false, error: toMessage(error) };
  if (!data?.length) return { ok: false, error: "작성중인 본인 작업일보만 삭제할 수 있습니다." };

  await removeReportFiles(data[0].project_id as string, reportId, (photos ?? []).map((p) => p.storage_path as string));
  refresh();
  return { ok: true };
}

/**
 * 삭제된 작업일보의 사진 파일을 정리한다. 작업일보 행이 사라지면 저장소 정책상 작성자 권한으로는
 * 지울 수 없으므로 관리자 클라이언트를 쓴다. 호출 전에 작성자 본인의 삭제가 성공했음을 확인해야 하며,
 * 대상은 해당 작업일보 폴더({project}/{report}/)로 한정한다. 정리에 실패해도 삭제 자체는 성공으로 본다.
 */
async function removeReportFiles(projectId: string, reportId: string, linked: string[]) {
  const folder = `${projectId}/${reportId}`;
  try {
    const bucket = createAdminClient().storage.from(PHOTO_BUCKET);
    // 작업일보에 연결되지 못하고 남은 파일도 함께 지운다
    const { data: listed } = await bucket.list(folder, { limit: 1000 });
    const paths = new Set(linked.filter((path) => path.startsWith(`${folder}/`)));
    for (const file of listed ?? []) paths.add(`${folder}/${file.name}`);
    if (paths.size === 0) return;
    const { error } = await bucket.remove([...paths]);
    if (error) console.error("[사진 정리 실패]", folder, error.message);
  } catch (e) {
    console.error("[사진 정리 실패]", folder, e);
  }
}

export async function reviewReport(
  reportId: string,
  decision: "approved" | "revision_requested",
  comment: string,
): Promise<ActionResult> {
  const { supabase } = await requireProject();
  const parsed = z
    .object({ id: uuidSchema, decision: z.enum(["approved", "revision_requested"]), comment: commentSchema })
    .safeParse({ id: reportId, decision, comment });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  if (decision === "revision_requested" && !parsed.data.comment) {
    return { ok: false, error: "보완 요청 사유를 입력해 주세요." };
  }
  const { error } = await supabase.rpc("review_report", {
    p_report: reportId,
    p_decision: decision,
    p_comment: parsed.data.comment || null,
  });
  if (error) return { ok: false, error: toMessage(error) };
  refresh(reportId);
  revalidatePath("/consolidated");
  revalidatePath("/progress");
  return { ok: true };
}

export async function requestReportChange(reportId: string, reason: string): Promise<ActionResult> {
  const { supabase } = await requireProject();
  const parsed = z.object({ id: uuidSchema, reason: requiredCommentSchema }).safeParse({ id: reportId, reason });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { error } = await supabase.rpc("request_report_change", { p_report: reportId, p_reason: parsed.data.reason });
  if (error) return { ok: false, error: toMessage(error) };
  refresh(reportId);
  return { ok: true };
}

export async function reviewChangeRequest(
  requestId: string,
  reportId: string,
  approve: boolean,
  comment: string,
): Promise<ActionResult> {
  const { supabase } = await requireProject();
  const parsed = z.object({ id: uuidSchema, comment: commentSchema }).safeParse({ id: requestId, comment });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { error } = await supabase.rpc("review_change_request", {
    p_request: requestId,
    p_approve: approve,
    p_comment: parsed.data.comment || null,
  });
  if (error) return { ok: false, error: toMessage(error) };
  refresh(reportId);
  revalidatePath("/consolidated");
  return { ok: true };
}

type PhotoResult = { id: string; url: string; caption: string | null; storage_path: string };

/**
 * 브라우저에서 저장소에 올린 사진을 작업일보에 연결한다.
 * 같은 경로로 다시 호출해도(응답 유실 후 재시도) 이미 연결된 사진을 그대로 돌려준다.
 */
export async function addPhoto(
  projectId: string,
  reportId: string,
  storagePath: string,
  caption: string,
): Promise<ActionResult<PhotoResult>> {
  const { supabase, project } = await requireProject();
  if (projectId !== project.id) return { ok: false, error: PROJECT_CHANGED };
  const parsed = z
    .object({ id: uuidSchema, path: z.string().max(300), caption: z.string().trim().max(200, "사진 설명은 200자 이내로 입력해 주세요.") })
    .safeParse({ id: reportId, path: storagePath, caption });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  if (!storagePath.startsWith(`${project.id}/${reportId}/`)) return { ok: false, error: "사진 경로가 올바르지 않습니다." };

  const inserted = await supabase
    .from("report_photos")
    .insert({ report_id: reportId, project_id: project.id, storage_path: storagePath, caption: parsed.data.caption || null })
    .select("id, caption, storage_path")
    .single();
  let photo = inserted.data;
  if (inserted.error) {
    // 앞선 호출이 이미 연결했을 수 있다 (재시도). 20장 제한 트리거가 중복 검사보다 먼저 실행되므로
    // 오류 코드와 무관하게 이미 연결된 경로인지 확인한다. 연결된 파일은 지우면 안 된다.
    {
      const { data: existing } = await supabase
        .from("report_photos")
        .select("id, caption, storage_path")
        .eq("report_id", reportId)
        .eq("storage_path", storagePath)
        .maybeSingle();
      photo = existing;
    }
    if (!photo) {
      // 연결하지 못한 파일은 남기지 않는다 (20장 제한 등 DB 가 거부한 경우 포함)
      await supabase.storage.from(PHOTO_BUCKET).remove([storagePath]);
      return { ok: false, error: toMessage(inserted.error) };
    }
  }
  if (!photo) return { ok: false, error: "사진을 등록하지 못했습니다. 다시 시도해 주세요." };
  const { data: signed } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrl(storagePath, PHOTO_URL_TTL);
  return {
    ok: true,
    data: {
      id: photo.id as string,
      caption: (photo.caption as string | null) ?? null,
      storage_path: photo.storage_path as string,
      url: signed?.signedUrl ?? "",
    },
  };
}

/** 사진 설명을 고친다. 작성중·보완 요청 상태인 본인 작업일보의 사진만 가능하다(RLS). */
export async function updatePhotoCaption(photoId: string, caption: string): Promise<ActionResult<{ caption: string | null }>> {
  const { supabase } = await requireProject();
  const parsed = z
    .object({ id: uuidSchema, caption: z.string().trim().max(200, "사진 설명은 200자 이내로 입력해 주세요.") })
    .safeParse({ id: photoId, caption });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const next = parsed.data.caption || null;
  const { data, error } = await supabase
    .from("report_photos")
    .update({ caption: next })
    .eq("id", photoId)
    .select("id, report_id");
  if (error) return { ok: false, error: toMessage(error) };
  if (!data?.length) {
    return { ok: false, error: "사진 설명을 수정할 수 없습니다. 제출된 작업일보의 사진은 수정할 수 없습니다." };
  }
  return { ok: true, data: { caption: next } };
}

export async function deletePhoto(photoId: string): Promise<ActionResult> {
  const { supabase } = await requireProject();
  if (!uuidSchema.safeParse(photoId).success) return { ok: false, error: "잘못된 요청입니다." };
  const { data, error } = await supabase.from("report_photos").delete().eq("id", photoId).select("storage_path, report_id");
  if (error) return { ok: false, error: toMessage(error) };
  if (!data?.length) return { ok: false, error: "사진을 삭제할 수 없습니다. 제출된 작업일보의 사진은 삭제할 수 없습니다." };
  await supabase.storage.from(PHOTO_BUCKET).remove([data[0].storage_path as string]);
  return { ok: true };
}
