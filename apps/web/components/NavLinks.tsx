"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/board", label: "Board" },
  { href: "/agents", label: "Agents" },
  { href: "/books", label: "Books" },
  { href: "/proof", label: "Proof" },
  { href: "/build", label: "Build an agent" },
];

/** Main navigation; the page you're on is underlined. */
export function NavLinks() {
  const path = usePathname();
  return (
    <nav aria-label="Main" style={{ display: "flex", flexWrap: "wrap", gap: 28 }}>
      {NAV.map((item) => {
        const here = path === item.href || path.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            className="nav-link"
            aria-current={here ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
