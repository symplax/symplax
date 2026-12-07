import Link from 'next/link';
import { Buddy } from '@/components/mascot';

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-4 text-center">
      <Buddy pose="confused" size={200} />
      <div className="space-y-2">
        <h1 className="text-5xl font-bold tracking-tight text-foreground">404</h1>
        <h2 className="text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mx-auto max-w-sm text-sm text-muted-foreground">
          Hmm, Buddy looked everywhere but couldn&apos;t find that page. It might have moved or never existed.
        </p>
      </div>
      <Link
        href="/dashboard"
        className="inline-flex items-center rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
      >
        Back to Dashboard
      </Link>
    </div>
  );
}
