import type { Metadata } from 'next'

/**
 * F1: the form-link page carries a one-time token in its address. Send no
 * referrer anywhere and keep it out of search engines.
 */
export const metadata: Metadata = {
  title: 'Your form',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function FormLinkLayout({ children }: { children: React.ReactNode }) {
  return children
}
