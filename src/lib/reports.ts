import "server-only";
import { PHOTO_BUCKET } from "./constants";
import type { SessionContext } from "./session";
import type { ReportPhoto } from "./types";

export interface PhotoView {
  id: string;
  storage_path: string;
  caption: string | null;
  url: string;
}

/**
 * 사진 임시 주소의 유효 시간(초). 작업일보 화면을 근무 시간 내내 열어 두어도
 * 사진이 깨지지 않도록 8시간으로 둔다.
 */
export const PHOTO_URL_TTL = 8 * 60 * 60;

/** 비공개 버킷의 사진을 볼 수 있는 임시(8시간) 주소를 만든다. */
export async function signPhotos(
  supabase: SessionContext["supabase"],
  photos: Pick<ReportPhoto, "id" | "storage_path" | "caption">[],
): Promise<PhotoView[]> {
  if (photos.length === 0) return [];
  const { data } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(
    photos.map((p) => p.storage_path),
    PHOTO_URL_TTL,
  );
  const urls = new Map((data ?? []).map((d) => [d.path, d.signedUrl]));
  return photos.map((p) => ({ ...p, url: urls.get(p.storage_path) ?? "" })).filter((p) => p.url);
}

export interface FormOptions {
  processes: { id: string; name: string }[];
  tasks: { id: string; title: string; process_id: string | null; progress: number }[];
}

/** 작업일보 작성 화면의 선택 항목(공정, 본인에게 배정된 미완료 업무) */
export async function loadFormOptions(session: SessionContext & { project: { id: string } }): Promise<FormOptions> {
  const { supabase, project, userId } = session;
  const [processes, tasks] = await Promise.all([
    supabase.from("processes").select("id, name").eq("project_id", project.id).order("sort_order"),
    supabase
      .from("tasks")
      .select("id, title, process_id, progress")
      .eq("project_id", project.id)
      .eq("assignee_id", userId)
      .neq("status", "done")
      .order("due_date", { nullsFirst: false }),
  ]);
  return { processes: processes.data ?? [], tasks: tasks.data ?? [] };
}
