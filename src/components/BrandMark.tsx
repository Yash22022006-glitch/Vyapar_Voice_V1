interface BrandMarkProps {
  size?: 'sm' | 'md';
}

export function BrandMark({ size = 'md' }: BrandMarkProps) {
  const box = size === 'sm' ? 'w-7 h-7' : 'w-8 h-8';
  return (
    <span
      className={`${box} rounded-full bg-gradient-to-br from-emerald-500 to-teal-600 inline-flex items-center justify-center shrink-0 shadow-sm`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="w-4 h-4 text-white" fill="none">
        <rect x="4" y="10" width="2" height="4" rx="1" fill="currentColor" />
        <rect x="8" y="7" width="2" height="10" rx="1" fill="currentColor" />
        <rect x="12" y="4" width="2.2" height="16" rx="1.1" fill="currentColor" />
        <rect x="16.2" y="7" width="2" height="10" rx="1" fill="currentColor" />
        <rect x="20" y="10" width="2" height="4" rx="1" fill="currentColor" />
      </svg>
    </span>
  );
}
