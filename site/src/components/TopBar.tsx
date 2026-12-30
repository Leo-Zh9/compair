// Parts of Studio's top bar. studio.css styles them.

import Link from "next/link";
import { SITE_NAME } from "@/lib/site";
import logo from "./logo.json";

export function IconChevronDown() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.2 6.2 8 10l3.8-3.8" />
    </svg>
  );
}

export function IconCheck() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.2 8.4 6.5 11.6l6.3-7.2" />
    </svg>
  );
}

export function IconX() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function StudioBrand() {
  return (
    <Link href="/" prefetch={false} className="studio-brand" aria-label={`${SITE_NAME} home`}>
      <svg viewBox={logo.viewBox} aria-hidden="true" dangerouslySetInnerHTML={{ __html: logo.markup }} />
      <span className="studio-brand-text">{SITE_NAME}</span>
    </Link>
  );
}

export function FilesTrigger({ name, detail, ...button }: { name: string; detail?: string | false } & React.ComponentProps<"button">) {
  return (
    <button type="button" className="studio-files-trigger" aria-haspopup="dialog" {...button}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.4 1.6h4.6A1.5 1.5 0 0 1 14 6.1v5.4a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
      </svg>
      <span className="studio-files-trigger-text">
        <span className="studio-files-trigger-name">{name}</span>
        {detail && <span className="studio-files-trigger-ver">{detail}</span>}
      </span>
      <span className="studio-chevron" aria-hidden="true"><IconChevronDown /></span>
    </button>
  );
}

export function ThemeButton({ dark, ...button }: { dark: boolean } & React.ComponentProps<"button">) {
  return (
    <button type="button" className="studio-top-btn is-icon-only studio-theme-btn" aria-pressed={dark} {...button}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {dark ? (
          <>
            <circle cx="8" cy="8" r="3" />
            <path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
          </>
        ) : <path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z" />}
      </svg>
    </button>
  );
}
