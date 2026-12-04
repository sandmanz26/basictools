// Ainz Internal Tool mark: a bold "A" with a crossbar node. Same drawing as public/favicon.svg.
export const BRAND_NAME = 'Ainz Internal Tool'

export function BrandLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4.5 20 12 4l7.5 16" />
      <path d="M8 14h8" />
      <circle cx="12" cy="14" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  )
}
