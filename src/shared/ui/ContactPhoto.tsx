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
  if (isPending)
    return (
      <span aria-hidden className={`shrink-0 rounded-full bg-selection-strong ${className}`} />
    );
  if (!data) return fallback;
  return <RoundPicture key={data} src={data} className={className} fallback={fallback} />;
}

/**
 * A round picture filling its box, or `fallback` if it fails to load. No
 * referrer is sent, which Google's image host can otherwise refuse (the
 * account's own picture loads from there, as in the sidebar).
 */
export function RoundPicture({
  src,
  className,
  fallback = null,
}: {
  src: string;
  className: string;
  fallback?: React.ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed(true)}
      className={`shrink-0 rounded-full object-cover ${className}`}
    />
  );
}
