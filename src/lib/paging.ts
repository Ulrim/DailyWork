/**
 * Supabase Data API(PostgREST)는 요청 한 번에 기본 1,000행까지만 돌려주고, 넘는 행은 오류 없이 잘라 낸다.
 * 집계·전체 목록처럼 행이 빠지면 안 되는 조회는 여기의 fetchAll 로 .range() 를 나눠 끝까지 읽는다.
 *
 * 주의
 * - 쿼리에는 반드시 유일한 값으로 끝나는 정렬(예: .order("work_date").order("id"))을 줘야 한다.
 *   정렬이 안정적이지 않으면 쪽 사이에서 행이 겹치거나 빠진다.
 * - PAGE_ROWS 는 Supabase 프로젝트의 "Max rows" 설정(기본 1000) 이하여야 한다.
 *   설정을 1000 미만으로 낮추면 첫 쪽이 끝난 것으로 보이므로 낮추지 않는다.
 */
export const PAGE_ROWS = 1000;
/** 한 화면에서 읽을 최대 행 수. 이 값에 걸리면 truncated 로 알린다. */
export const MAX_ROWS = 50_000;

export interface PageError {
  message?: string;
  code?: string;
  details?: string;
}

export interface PageResult<T> {
  data: T[];
  /** 중간에 실패하면 그때까지 읽은 행과 함께 오류를 돌려준다. */
  error: PageError | null;
  /** maxRows 에 걸려 뒤쪽 행을 읽지 않았으면 true */
  truncated: boolean;
}

/** 요청한 범위가 전체 행 수를 넘었다는 PostgREST 응답인지 */
export function isRangeEnd(error: PageError | null | undefined): boolean {
  return error?.code === "PGRST103";
}

type PageResponse<T> = { data: T[] | null; error: PageError | null };

/**
 * 쪽 단위로 끝까지 읽는다.
 *
 * @example
 * const { data, error, truncated } = await fetchAll<Task>((from, to) =>
 *   supabase.from("tasks").select("*").eq("project_id", id).order("created_at").order("id").range(from, to),
 * );
 */
export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<PageResponse<T>>,
  options: { pageSize?: number; maxRows?: number } = {},
): Promise<PageResult<T>> {
  const pageSize = Math.max(1, options.pageSize ?? PAGE_ROWS);
  const maxRows = Math.max(1, options.maxRows ?? MAX_ROWS);
  const rows: T[] = [];
  for (;;) {
    const from = rows.length;
    const { data, error } = await page(from, from + pageSize - 1);
    if (error) {
      // 끝을 지난 범위를 요청하면 PostgREST 가 PGRST103(416)을 돌려줄 수 있다. 첫 쪽이 아니면 끝으로 본다.
      if (from > 0 && isRangeEnd(error)) return { data: rows, error: null, truncated: false };
      return { data: rows, error, truncated: false };
    }
    const batch = data ?? [];
    for (const row of batch) rows.push(row);
    if (batch.length < pageSize) return { data: rows, error: null, truncated: false };
    if (rows.length >= maxRows) return { data: rows, error: null, truncated: true };
  }
}

/** 배열을 size 개씩 나눈다. 긴 .in() 조건으로 주소가 지나치게 길어지는 것을 막는 데 쓴다. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const step = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += step) out.push(items.slice(i, i + step));
  return out;
}

/** .in() 한 번에 넣을 식별자 수 (uuid 36자 기준 주소 길이 약 4KB) */
export const IN_CHUNK = 100;

/**
 * 식별자 목록이 길 때 .in() 조회를 나눠 실행하고 합친다. 나눈 조회 하나하나도 끝까지 읽는다.
 * 묶음 사이의 순서는 보장하지 않으므로 필요하면 호출한 쪽에서 다시 정렬한다.
 */
export async function fetchByIds<T>(
  ids: readonly string[],
  page: (ids: string[], from: number, to: number) => PromiseLike<PageResponse<T>>,
  options: { chunkSize?: number; pageSize?: number; maxRows?: number } = {},
): Promise<PageResult<T>> {
  const unique = [...new Set(ids)];
  const results = await Promise.all(
    chunk(unique, options.chunkSize ?? IN_CHUNK).map((part) => fetchAll<T>((from, to) => page(part, from, to), options)),
  );
  return {
    data: results.flatMap((r) => r.data),
    error: results.find((r) => r.error)?.error ?? null,
    truncated: results.some((r) => r.truncated),
  };
}
