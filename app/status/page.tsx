'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowLeft } from 'lucide-react';

type ServiceStatus = 'checking' | 'operational' | 'degraded' | 'down';

interface Service {
  name: string;
  description: string;
  status: ServiceStatus;
}

const statusConfig: Record<ServiceStatus, { label: string; dot: string; badge: string }> = {
  checking:    { label: 'Checking…',   dot: 'bg-muted-foreground animate-pulse', badge: 'text-muted-foreground bg-muted border-border' },
  operational: { label: 'Operational', dot: 'bg-emerald-500',                    badge: 'text-emerald-600 bg-emerald-500/10 border-emerald-500/20 dark:text-emerald-400' },
  degraded:    { label: 'Degraded',    dot: 'bg-amber-500',                      badge: 'text-amber-600 bg-amber-500/10 border-amber-500/20 dark:text-amber-400' },
  down:        { label: 'Down',        dot: 'bg-destructive',                    badge: 'text-destructive bg-destructive/10 border-destructive/20' },
};

const INITIAL_SERVICES: Service[] = [
  { name: 'API & Backend',        description: 'Core REST API, authentication, and database', status: 'checking' },
  { name: 'Dashboard',            description: 'Web application and user interface',           status: 'checking' },
  { name: 'Deployment Pipeline',  description: 'Build queue, image registry, and delivery',   status: 'checking' },
  { name: 'Real-time Monitoring', description: 'Metrics streaming and socket connections',     status: 'checking' },
];

function overallStatus(services: Service[]): ServiceStatus {
  if (services.some(s => s.status === 'checking')) return 'checking';
  if (services.some(s => s.status === 'down'))     return 'down';
  if (services.some(s => s.status === 'degraded')) return 'degraded';
  return 'operational';
}

export default function StatusPage() {
  const [services, setServices] = useState<Service[]>(INITIAL_SERVICES);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  const check = async () => {
    setServices(INITIAL_SERVICES);

    let apiUp = false;
    try {
      const base = process.env.NEXT_PUBLIC_API_URL?.replace(/\/api\/?$/, '');
      const res = await fetch(`${base}/health`, { cache: 'no-store' });
      const data = await res.json();
      apiUp = res.ok && data.status === 'ok';
    } catch {
      apiUp = false;
    }

    setServices([
      { name: 'API & Backend',        description: 'Core REST API, authentication, and database', status: apiUp ? 'operational' : 'down' },
      { name: 'Dashboard',            description: 'Web application and user interface',           status: 'operational' },
      { name: 'Deployment Pipeline',  description: 'Build queue, image registry, and delivery',   status: apiUp ? 'operational' : 'degraded' },
      { name: 'Real-time Monitoring', description: 'Metrics streaming and socket connections',     status: apiUp ? 'operational' : 'degraded' },
    ]);
    setCheckedAt(new Date());
  };

  useEffect(() => { check(); }, []);

  const overall = overallStatus(services);
  const overallConf = statusConfig[overall];

  return (
    <div className="min-h-screen bg-background">
      {/* Nav */}
      <div className="border-b border-border/50">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3 group">
            <div className="flex items-center justify-center w-8 h-8 rounded-full border border-border bg-muted/30 group-hover:bg-muted/80 transition-colors">
              <ArrowLeft className="w-4 h-4 text-muted-foreground group-hover:text-foreground transition-colors" />
            </div>
            <div className="flex items-center gap-2">
              <div className="relative w-4 h-4">
                <Image
                  src="/symplax-icon.png"
                  alt="Symplax Logo"
                  fill
                  className="object-contain opacity-70 group-hover:opacity-100 transition-opacity"
                  priority
                />
              </div>
              <span className="text-sm font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                Return to symplax.com
              </span>
            </div>
          </Link>
          <span className="text-xs text-muted-foreground font-mono uppercase tracking-widest hidden sm:block">System Status</span>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-16 space-y-8 sm:space-y-12">
        {/* Overall status banner */}
        <div className={`rounded-2xl border p-5 sm:p-8 ${
          overall === 'operational' ? 'bg-emerald-500/5 border-emerald-500/20' :
          overall === 'degraded'    ? 'bg-amber-500/5 border-amber-500/20' :
          overall === 'down'        ? 'bg-destructive/5 border-destructive/20' :
          'bg-muted/30 border-border'
        }`}>
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-4">
            <div className="flex items-center gap-3">
              <div className={`h-3 w-3 rounded-full shrink-0 ${overallConf.dot}`} />
              <p className="text-lg sm:text-xl font-bold text-foreground">
                {overall === 'checking'    && 'Checking systems…'}
                {overall === 'operational' && 'All systems operational'}
                {overall === 'degraded'    && 'Partial degradation'}
                {overall === 'down'        && 'Service disruption'}
              </p>
            </div>
            
            <div className="flex flex-col sm:flex-row sm:items-center flex-1 w-full gap-4 sm:gap-4">
              {checkedAt && (
                <p className="text-xs sm:text-sm text-muted-foreground font-mono sm:mr-auto sm:ml-4">
                  Last checked: {checkedAt.toLocaleTimeString()}
                </p>
              )}
              
              <button
                onClick={check}
                className="w-full sm:w-auto text-xs font-mono text-muted-foreground hover:text-foreground transition-colors border border-border rounded-lg px-4 py-2 sm:px-3 sm:py-1.5 hover:bg-muted"
              >
                Refresh
              </button>
            </div>
          </div>
        </div>

        {/* Services */}
        <div className="space-y-3">
          <h2 className="text-xs font-mono uppercase tracking-widest text-muted-foreground px-1">Services</h2>
          <div className="rounded-2xl border border-border overflow-hidden divide-y divide-border/60 bg-card">
            {services.map((service) => {
              const conf = statusConfig[service.status];
              return (
                <div key={service.name} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-6 px-5 sm:px-6 py-4 sm:py-5">
                  <div>
                    <p className="font-medium text-foreground">{service.name}</p>
                    <p className="text-xs sm:text-sm text-muted-foreground mt-1 sm:mt-0.5">{service.description}</p>
                  </div>
                  <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full border text-[10px] sm:text-xs font-bold uppercase tracking-wider self-start sm:self-auto shrink-0 ${conf.badge}`}>
                    {conf.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer note */}
        <p className="text-center text-sm text-muted-foreground">
          Experiencing an issue?{' '}
          <a href="https://x.com/symplaxhq" target="_blank" rel="noopener noreferrer" className="text-foreground hover:underline">
            Follow @symplaxhq on X
          </a>{' '}
          for updates.
        </p>
      </div>
    </div>
  );
}
