import Link from 'next/link';
import {
  ArrowRight,
  MessageSquare,
  BookOpen,
  Server,
  Rocket,
  AlertTriangle,
  Key,
  ChevronDown,
  LayoutDashboard,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';

const faqs = [
  {
    question: 'My server shows as offline but it is running.',
    answer:
      'This usually means the Symplax agent on your server has stopped. SSH into your server and run the agent restart command. If the agent was never installed, follow the Quick Start guide to install it.',
  },
  {
    question: 'SSH connection keeps failing when I add a server.',
    answer:
      'Check that the IP address and port are correct, the SSH user has permission to connect, and your firewall allows inbound connections on port 22 (or your custom SSH port). Make sure you are using the right authentication method — SSH key or password.',
  },
  {
    question: 'My deployment is stuck in "Building" state.',
    answer:
      'This can happen if the build process ran out of memory or the build command exited with an error. Open the app page, go to the Logs tab, and check the build output for the specific error. Common causes are missing environment variables or a failing npm install.',
  },
  {
    question: 'Metrics are not showing up in the dashboard.',
    answer:
      'Metrics are sent by the agent installed on your server. If the agent is online but metrics are missing, try restarting the agent. Metrics are stored every 10 seconds and displayed in real time via WebSocket.',
  },
  {
    question: 'I accidentally deleted a server — can I recover it?',
    answer:
      'Deleting a server removes it from Symplax but does not touch your actual VPS. You can re-add the server at any time by going to Servers → Add Server and following the connection steps again.',
  },
  {
    question: 'How do I upgrade or downgrade my plan?',
    answer:
      'Go to Settings → Billing to manage your subscription. Changes take effect immediately and are prorated for the current billing period.',
  },
];

const commonIssues = [
  {
    icon: <Server className="h-5 w-5 text-primary" />,
    title: 'Server offline or unreachable',
    description: 'Agent stopped, firewall blocking connections, or IP changed.',
    href: '/docs/servers/connecting',
  },
  {
    icon: <Rocket className="h-5 w-5 text-primary" />,
    title: 'Deployment not starting',
    description: 'Missing env vars, build errors, or port conflicts.',
    href: '/docs/deployments/applications',
  },
  {
    icon: <Key className="h-5 w-5 text-primary" />,
    title: 'SSH key authentication failing',
    description: 'Wrong key format, permissions issue, or mismatched user.',
    href: '/docs/security/ssh-keys',
  },
  {
    icon: <AlertTriangle className="h-5 w-5 text-primary" />,
    title: 'High CPU or memory usage',
    description: 'Check which process is consuming resources via the Metrics tab.',
    href: '/docs/servers/monitoring',
  },
];

export default function HelpPage() {
  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">

        {/* Back to Dashboard */}
        <div className="mb-8">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-primary transition-colors hover:text-primary/80"
          >
            <LayoutDashboard className="h-4 w-4" />
            Dashboard
          </Link>
        </div>

        {/* Header */}
        <div className="mb-12 space-y-3">
          <h1 className="text-4xl font-bold tracking-tight text-foreground">Help Center</h1>
          <p className="text-lg text-muted-foreground">
            Quick answers to the most common issues. If you can't find what you need, reach out directly.
          </p>
        </div>

        {/* Common Issues */}
        <section className="mb-12">
          <h2 className="mb-4 text-xl font-semibold text-foreground">Common Issues</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {commonIssues.map((issue) => (
              <Link
                key={issue.href}
                href={issue.href}
                className="group flex items-start gap-4 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-accent/40"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  {issue.icon}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground">{issue.title}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{issue.description}</p>
                </div>
                <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
              </Link>
            ))}
          </div>
        </section>

        {/* FAQ */}
        <section className="mb-12">
          <h2 className="mb-4 text-xl font-semibold text-foreground">Frequently Asked Questions</h2>
          <div className="divide-y divide-border rounded-xl border border-border bg-card">
            {faqs.map((faq, i) => (
              <details key={i} className="group px-5 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4">
                  <span className="text-sm font-medium text-foreground">{faq.question}</span>
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{faq.answer}</p>
              </details>
            ))}
          </div>
        </section>

        {/* Contact + Docs */}
        <section className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-border bg-card p-6">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
              <MessageSquare className="h-5 w-5 text-primary" />
            </div>
            <h3 className="mb-1 text-base font-semibold text-foreground">Contact Support</h3>
            <p className="mb-4 text-sm text-muted-foreground">
              Reach us on X for the fastest response. We typically reply within a few hours.
            </p>
            <Button asChild size="sm">
              <a href="https://x.com/symplaxhq" target="_blank" rel="noreferrer">
                <Icon icon="mdi:twitter" className="mr-2 h-4 w-4" />
                Message us on X
              </a>
            </Button>
          </div>

          <div className="rounded-xl border border-border bg-card p-6">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
              <BookOpen className="h-5 w-5 text-primary" />
            </div>
            <h3 className="mb-1 text-base font-semibold text-foreground">Read the Docs</h3>
            <p className="mb-4 text-sm text-muted-foreground">
              In-depth guides covering every feature — from connecting servers to CI/CD pipelines.
            </p>
            <Button asChild size="sm" variant="outline">
              <Link href="/docs">
                Browse Documentation
                <ArrowRight className="ml-2 h-4 w-4" />
              </Link>
            </Button>
          </div>
        </section>

      </div>
    </div>
  );
}
