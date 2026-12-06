/** Where the approved ARO AI icon is served (public/brand/aro-icon.png): the same file as the app's icon. */
export const ARO_ICON_SRC = '/brand/aro-icon.png';

/**
 * The approved ARO AI icon (green globe, ribbon A, orbital ring, dark background), shown exactly as supplied.
 * It is never redrawn or approximated; until the file is added, a plain dark tile holds its place.
 */
export function LogoMark({ size = 28 }: { size?: number }) {
  // A background image, not an <img>: a missing file then leaves the plain tile, with no broken-image mark,
  // even before the page's scripts have loaded.
  return (
    <span
      role="img"
      aria-label="ARO AI"
      className="inline-block shrink-0 border border-border bg-cover bg-center"
      style={{ width: size, height: size, borderRadius: size * 0.22, backgroundColor: '#050905', backgroundImage: `url(${ARO_ICON_SRC})` }}
    />
  );
}

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <LogoMark size={size} />
      <span className="font-bold tracking-wide text-text-primary" style={{ fontSize: size * 0.8 }}>ARO AI</span>
    </span>
  );
}
