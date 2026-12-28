const half = 'M50 10H28.25a13.75 13.75 0 0 0 0 27.5H30.5v-14H50z'

/** The S from assets/mark.svg: two equal halves, one handed to the other. */
export function Logo({ size }: { size: number }) {
  return (
    <svg className="logo" viewBox="10 10 44 44" width={size} height={size} aria-hidden>
      <path d={half} />
      <path d={half} transform="rotate(180 32 32)" />
    </svg>
  )
}
