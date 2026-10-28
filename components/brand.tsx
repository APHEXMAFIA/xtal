import Link from "next/link";

export function Brand({ preview = false }: { preview?: boolean }) {
  return (
    <Link
      className="brand"
      href={preview ? "/?preview=1" : "/"}
      aria-label="XTAL market"
    >
      {/* Viewports reuse the supplied artwork without changing its letterforms. */}
      <svg className="brand-mark" viewBox="270 120 715 800" aria-hidden="true">
        <image href="/brand/xtal-logo-source.png" width="1254" height="1254" />
      </svg>
      <svg className="brand-label" viewBox="200 928 855 184" aria-hidden="true">
        <image href="/brand/xtal-logo-source.png" width="1254" height="1254" />
      </svg>
    </Link>
  );
}
export function Money({ value, unit }: { value: string; unit: string }) {
  return (
    <span className="money">
      {value}
      <span className="unit"> {unit}</span>
    </span>
  );
}
