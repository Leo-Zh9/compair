import Link from "next/link";

export interface Crumb {
  href?: string;
  label: string;
}

export default function TopBar({ items, children }: { items: Crumb[]; children?: React.ReactNode }) {
  return (
    <header className="topbar">
      <Link href="/" className="brand">
        Compair
      </Link>
      <nav className="crumbs" aria-label="breadcrumbs">
        {items.map((c, i) => (
          <span key={i} className="row" style={{ gap: 6 }}>
            {i > 0 && <span>/</span>}
            {c.href ? <Link href={c.href}>{c.label}</Link> : <span>{c.label}</span>}
          </span>
        ))}
      </nav>
      <div style={{ marginLeft: "auto" }} className="row">
        {children}
      </div>
    </header>
  );
}
