'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

interface Crumb {
  label: string;
  href?: string; // if omitted, rendered as the current (non-clickable) item
}

interface PageBreadcrumbProps {
  items: Crumb[];
}

/* * * Breadcrumb navigation bar that replaces back-arrow buttons. * * Usage: * <PageBreadcrumb items={[ * { label: 'Servers', href: '/dashboard/servers' }, * { label: 'My VPS', href: '/dashboard/servers/abc' }, * { label: 'Explorer' }, * ]} /> */
export default function PageBreadcrumb({ items }: PageBreadcrumbProps) {
  return (
    <nav className="flex items-center gap-1 text-sm">
      {items.map((crumb, i) => {
        const isLast = i === items.length - 1;
        return (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50" />}
            {crumb.href && !isLast ? (
              <Link
                href={crumb.href}
                className="text-primary transition-colors hover:text-primary/80 hover:underline"
              >
                {crumb.label}
              </Link>
            ) : (
              <span className="font-semibold text-foreground">{crumb.label}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
