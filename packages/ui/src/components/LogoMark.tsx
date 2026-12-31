import type { JSX } from 'react'

/** Loamium の芽のロゴ。製品のマークなので lucide には無い (アイコンは lucide を使う) */
export function LogoMark(): JSX.Element {
  return (
    <span className="brand-badge" aria-hidden="true">
      <svg viewBox="0 0 512 512" fill="currentColor">
        <ellipse cx="256" cy="374" rx="98" ry="15" opacity="0.32" />
        <path d="M256 378 C 252 344 254 322 256 300" fill="none" stroke="currentColor" strokeWidth="26" strokeLinecap="round" />
        <path d="M256 308 C 270 258 312 226 360 216 C 350 262 318 296 256 308 Z" />
        <path d="M256 308 C 242 258 200 226 152 216 C 162 262 194 296 256 308 Z" opacity="0.9" />
      </svg>
    </span>
  )
}
