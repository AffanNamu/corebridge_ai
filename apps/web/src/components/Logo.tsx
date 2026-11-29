export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <defs>
        <linearGradient id="aro-logo" gradientUnits="userSpaceOnUse" x1="0" y1="100" x2="100" y2="0">
          <stop offset="0" stopColor="#EC4899" />
          <stop offset="0.35" stopColor="#A855F7" />
          <stop offset="0.7" stopColor="#5B7CFF" />
          <stop offset="1" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <path d="M12 90 L50 10 L88 90" fill="none" stroke="url(#aro-logo)" strokeWidth="17" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M36 70 L62 70" fill="none" stroke="url(#aro-logo)" strokeWidth="11" strokeLinecap="round" />
    </svg>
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
