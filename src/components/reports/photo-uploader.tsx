"use client";

import { Camera, ImagePlus, Loader2, RotateCw, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { addPhoto, deletePhoto, updatePhotoCaption } from "@/app/(app)/reports/actions";
import { Button } from "@/components/ui/button";
import { FormError, Input } from "@/components/ui/form";
import { PHOTO_BUCKET } from "@/lib/constants";
import type { PhotoView } from "@/lib/reports";
import { createClient } from "@/lib/supabase/client";

const MAX_EDGE = 1600;
const MAX_PHOTOS = 20;
const CAPTION_MAX = 200;
const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "heic", "heif"];

const LIMIT_MESSAGE = `사진은 작업일보당 ${MAX_PHOTOS}장까지 등록할 수 있습니다.`;
const CONVERT_MESSAGE =
  "이 사진은 변환할 수 없는 형식(HEIC 등)입니다. JPG 또는 PNG 사진을 선택하거나, 휴대폰 카메라 설정에서 사진 형식을 'JPG(호환성 우선)'로 바꾼 뒤 다시 촬영해 주세요.";
const NETWORK_MESSAGE = "네트워크 문제로 사진을 올리지 못했습니다. 연결 상태를 확인한 뒤 '다시 시도'를 눌러 주세요.";

/** 다시 시도해도 소용없는 실패(형식 문제 등) */
class PermanentError extends Error {}

const extensionOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

function isImage(file: File): boolean {
  if (file.type) return file.type.startsWith("image/");
  // 일부 기기는 형식을 알려 주지 않는다. 확장자로 판단한다.
  return IMAGE_EXTENSIONS.includes(extensionOf(file.name));
}

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // 아래의 <img> 해석을 한 번 더 시도한다
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("decode"));
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("decode");
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/**
 * 휴대폰 사진을 긴 변 1600px JPEG 로 줄인다.
 * 브라우저가 해석하지 못하는 형식(HEIC 등)은 올려도 화면에 보이지 않으므로 원본을 올리지 않고 실패로 처리한다.
 */
async function shrink(file: File): Promise<Blob> {
  let blob: Blob | null = null;
  try {
    const image = await decode(file);
    try {
      const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas");
      context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    } finally {
      image.release();
    }
  } catch {
    blob = null;
  }
  if (!blob || blob.size === 0) throw new PermanentError(CONVERT_MESSAGE);
  return blob;
}

function uploadMessage(message: string | undefined): string {
  const text = (message ?? "").toLowerCase();
  if (text.includes("maximum allowed size") || text.includes("too large") || text.includes("payload")) {
    return "사진 용량이 너무 큽니다. 10MB 이하의 사진을 선택해 주세요.";
  }
  if (text.includes("mime") || text.includes("not supported")) return CONVERT_MESSAGE;
  if (text.includes("row-level security") || text.includes("unauthorized") || text.includes("jwt")) {
    return "사진을 올릴 권한이 없습니다. 이미 제출했거나 로그인이 만료되었을 수 있습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.";
  }
  return NETWORK_MESSAGE;
}

interface FailedPhoto {
  key: string;
  file: File;
  message: string;
  /** 저장소에는 올라갔지만 작업일보 연결 결과를 받지 못한 경우의 경로. 다시 시도할 때 같은 경로로 연결한다. */
  uploadedPath: string | null;
}

export function PhotoUploader({
  projectId,
  initial,
  ensureReportId,
}: {
  projectId: string;
  initial: PhotoView[];
  /** 아직 저장되지 않은 작업일보라면 임시저장 후 id 를 돌려준다. 실패하면 사유를 돌려준다. */
  ensureReportId: () => Promise<{ id: string } | { error: string }>;
}) {
  const [photos, setPhotos] = useState(initial);
  const [captions, setCaptions] = useState<Record<string, string>>(() =>
    Object.fromEntries(initial.map((p) => [p.id, p.caption ?? ""])),
  );
  const [captionError, setCaptionError] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<FailedPhoto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const albumRef = useRef<HTMLInputElement>(null);
  const countRef = useRef(initial.length);

  /** 사진 1장을 올리고 작업일보에 연결한다. 실패하면 예외를 던진다. */
  async function uploadOne(reportId: string, entry: { file: File; uploadedPath: string | null }, track: (path: string | null) => void) {
    let path = entry.uploadedPath;
    if (!path) {
      const blob = await shrink(entry.file);
      const next = `${projectId}/${reportId}/${crypto.randomUUID()}.jpg`;
      const { error: uploadError } = await createClient().storage.from(PHOTO_BUCKET).upload(next, blob, { contentType: "image/jpeg" });
      if (uploadError) throw new Error(uploadMessage(uploadError.message));
      path = next;
      track(path);
    }
    // 여기서 응답을 받지 못하면(예외) 경로를 기억해 두었다가 같은 경로로 다시 연결한다. 서버는 중복 연결을 하지 않는다.
    const result = await addPhoto(projectId, reportId, path, "");
    if (!result || !result.ok || !result.data) {
      track(null); // 서버가 거부하면서 올린 파일을 지웠다
      throw new Error((result && !result.ok && result.error) || NETWORK_MESSAGE);
    }
    const photo = result.data;
    countRef.current += 1;
    setPhotos((prev) => (prev.some((p) => p.id === photo.id) ? prev : [...prev, photo]));
    setCaptions((prev) => ({ ...prev, [photo.id]: photo.caption ?? "" }));
  }

  async function run(entries: { key: string; file: File; uploadedPath: string | null }[]) {
    if (!entries.length || busy) return;
    setError(null);
    setBusy(true);
    const stillFailed: FailedPhoto[] = [];
    try {
      let reportId: string | null = null;
      let reason = NETWORK_MESSAGE;
      try {
        const ensured = await ensureReportId();
        if ("id" in ensured) reportId = ensured.id;
        else reason = `작업일보를 먼저 저장해야 사진을 올릴 수 있습니다. ${ensured.error}`;
      } catch {
        // 연결 문제로 임시저장하지 못했다
      }
      if (!reportId) {
        // 고른 사진(특히 방금 촬영한 사진)을 버리지 않고 다시 시도할 수 있게 남긴다
        stillFailed.push(...entries.map((e) => ({ ...e, message: "작업일보 저장 후 다시 시도해 주세요." })));
        setError(reason);
        return;
      }
      for (const entry of entries) {
        let uploadedPath = entry.uploadedPath;
        try {
          if (!isImage(entry.file)) throw new PermanentError("이미지 파일만 등록할 수 있습니다.");
          if (countRef.current >= MAX_PHOTOS) throw new PermanentError(LIMIT_MESSAGE);
          await uploadOne(reportId, entry, (path) => {
            uploadedPath = path;
          });
        } catch (e) {
          const message = e instanceof Error && /[가-힣]/.test(e.message) ? e.message : NETWORK_MESSAGE;
          if (e instanceof PermanentError) setError(entries.length > 1 ? `${entry.file.name}: ${message}` : message);
          else stillFailed.push({ ...entry, uploadedPath, message });
        }
      }
      if (stillFailed.length) {
        setError((prev) => prev ?? `사진 ${stillFailed.length}장을 올리지 못했습니다. 아래에서 다시 시도해 주세요.`);
      }
    } finally {
      const retried = new Set(entries.map((e) => e.key));
      setFailed((prev) => [...prev.filter((f) => !retried.has(f.key)), ...stillFailed]);
      setBusy(false);
      if (cameraRef.current) cameraRef.current.value = "";
      if (albumRef.current) albumRef.current.value = "";
    }
  }

  function handleFiles(list: FileList | null) {
    // 입력란을 비워도 File 객체는 계속 쓸 수 있다
    const files = Array.from(list ?? []);
    if (!files.length) return;
    if (countRef.current + failed.length + files.length > MAX_PHOTOS) {
      setError(LIMIT_MESSAGE);
      if (cameraRef.current) cameraRef.current.value = "";
      if (albumRef.current) albumRef.current.value = "";
      return;
    }
    void run(files.map((file) => ({ key: crypto.randomUUID(), file, uploadedPath: null })));
  }

  function dismiss(entry: FailedPhoto) {
    // 연결 결과를 받지 못한 파일은 지우지 않는다. 서버에서 이미 연결되었을 수 있고,
    // 그런 사진은 화면을 새로 고치면 목록에 나타나 직접 삭제할 수 있다.
    setFailed((prev) => prev.filter((f) => f.key !== entry.key));
  }

  async function remove(id: string) {
    if (!confirm("이 사진을 삭제할까요?")) return;
    setError(null);
    try {
      const result = await deletePhoto(id);
      if (!result.ok) return setError(result.error);
      countRef.current = Math.max(0, countRef.current - 1);
      setPhotos((prev) => prev.filter((p) => p.id !== id));
    } catch {
      setError("네트워크 문제로 사진을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    }
  }

  async function saveCaption(photo: PhotoView) {
    const text = (captions[photo.id] ?? "").trim();
    if (text === (photo.caption ?? "")) return;
    const fail = (message: string) => setCaptionError((prev) => ({ ...prev, [photo.id]: message }));
    try {
      const result = await updatePhotoCaption(photo.id, text);
      if (!result.ok) return fail(result.error);
      const saved = result.data?.caption ?? null;
      setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, caption: saved } : p)));
      setCaptionError((prev) => {
        const { [photo.id]: _removed, ...rest } = prev;
        return rest;
      });
    } catch {
      fail("설명을 저장하지 못했습니다. 연결을 확인한 뒤 입력란을 다시 눌렀다 떼어 주세요.");
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" size="lg" disabled={busy} onClick={() => cameraRef.current?.click()}>
          {busy ? <Loader2 className="animate-spin" /> : <Camera />} 사진 촬영
        </Button>
        <Button variant="outline" size="lg" disabled={busy} onClick={() => albumRef.current?.click()}>
          <ImagePlus /> 앨범에서 선택
        </Button>
      </div>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden data-testid="camera-input" onChange={(e) => handleFiles(e.target.files)} />
      <input ref={albumRef} type="file" accept="image/*" multiple hidden data-testid="album-input" onChange={(e) => handleFiles(e.target.files)} />
      <FormError message={error} />

      {failed.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3" data-testid="photo-failed">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-amber-900">올리지 못한 사진 {failed.length}장</p>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(failed)}>
              <RotateCw /> 모두 다시 시도
            </Button>
          </div>
          <ul className="mt-2 space-y-2">
            {failed.map((entry) => (
              <li key={entry.key} className="flex items-center gap-2 text-sm text-amber-900">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{entry.file.name || "촬영한 사진"}</p>
                  <p className="text-xs">{entry.message}</p>
                </div>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run([entry])}>다시 시도</Button>
                <button
                  type="button"
                  aria-label="올리지 못한 사진 제외"
                  disabled={busy}
                  onClick={() => dismiss(entry)}
                  className="flex size-9 shrink-0 items-center justify-center rounded-lg text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {photos.map((photo) => (
            <li key={photo.id} className="space-y-1.5">
              <div className="relative aspect-square overflow-hidden rounded-lg bg-gray-100">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.url} alt={photo.caption ? `현장 사진: ${photo.caption}` : "현장 사진"} className="size-full object-cover" />
                <button
                  type="button"
                  aria-label="사진 삭제"
                  onClick={() => remove(photo.id)}
                  className="absolute right-1 top-1 flex size-9 items-center justify-center rounded-full bg-black/60 text-white"
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
              <Input
                aria-label="사진 설명"
                placeholder="사진 설명 (선택)"
                maxLength={CAPTION_MAX}
                enterKeyHint="done"
                value={captions[photo.id] ?? ""}
                onChange={(e) => setCaptions((prev) => ({ ...prev, [photo.id]: e.target.value }))}
                onBlur={() => void saveCaption(photo)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                className="h-10"
              />
              {captionError[photo.id] && <p role="alert" className="text-xs text-red-700">{captionError[photo.id]}</p>}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-gray-500">
        사진은 자동으로 축소되어 올라가며, 설명은 입력란을 벗어나면 저장됩니다. ({photos.length}/{MAX_PHOTOS})
      </p>
    </div>
  );
}
