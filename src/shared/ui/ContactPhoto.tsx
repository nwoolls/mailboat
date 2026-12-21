import { useState } from "react";
import type { ContactPhotoId } from "../../platform/tauri/bindings";
import { useContactPhoto } from "../lib/queries";

/**
 * A contact's photo, round, filling its box (`className` sets the size).
 * Until the picture is read, the box shows a plain circle; if it can't be
 * shown, `fallback` takes its place (nothing by default).
 */
export function ContactPhoto({
  id,
  className,
  fallback = null,
}: {
  id: ContactPhotoId;
  className: string;
  fallback?: React.ReactNode;
}) {
  const { data, isPending } = useContactPhoto(id);
  const [failed, setFailed] = useState<string | null>(null);
  if (isPending)
    return (
      <span aria-hidden className={`shrink-0 rounded-full bg-selection-strong ${className}`} />
    );
  if (!data || failed === data) return fallback;
  return (
    <img
      src={data}
      alt=""
      aria-hidden
      draggable={false}
      onError={() => setFailed(data)}
      className={`shrink-0 rounded-full object-cover ${className}`}
    />
  );
}
