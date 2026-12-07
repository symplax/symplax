'use client';

import { useMemo } from 'react';
import { Icon } from '@iconify/react';
import type { Server } from '@/lib/api-types';

interface ServerAvatarProps {
  server: Server;
  className?: string;
}

function getOsConfig(os?: string): { icon: string; bg: string } {
  const o = os?.toLowerCase() || '';
  if (o.includes('ubuntu'))  return { icon: 'logos:ubuntu',                    bg: 'bg-orange-500/15' };
  if (o.includes('debian'))  return { icon: 'logos:debian',                    bg: 'bg-red-500/15' };
  if (o.includes('centos'))  return { icon: 'logos:centos-icon',               bg: 'bg-purple-600/15' };
  if (o.includes('fedora'))  return { icon: 'logos:fedora',                    bg: 'bg-blue-500/15' };
  if (o.includes('arch'))    return { icon: 'logos:archlinux',                 bg: 'bg-blue-400/15' };
  if (o.includes('alpine'))  return { icon: 'simple-icons:alpinelinux',        bg: 'bg-slate-500/15' };
  if (o.includes('amazon') || o.includes('amzn'))
                             return { icon: 'logos:aws',                       bg: 'bg-orange-400/15' };
  if (o.includes('rocky'))   return { icon: 'simple-icons:rockylinux',         bg: 'bg-emerald-600/15' };
  if (o.includes('alma'))    return { icon: 'simple-icons:almalinux',          bg: 'bg-blue-600/15' };
  if (o.includes('windows')) return { icon: 'logos:microsoft-windows-icon',   bg: 'bg-blue-500/15' };
  return                            { icon: 'logos:linux-tux',                 bg: 'bg-zinc-600/20' };
}

export default function ServerAvatar({ server, className = '' }: ServerAvatarProps) {
  const initial = useMemo(() => server.name?.charAt(0).toUpperCase() ?? 'S', [server.name]);
  const { icon, bg } = useMemo(() => getOsConfig(server.os), [server.os]);

  return (
    <div className={`${bg} rounded-xl overflow-hidden flex-shrink-0 flex items-center justify-center ${className}`}>
      {server.os
        ? <Icon icon={icon} className="h-7 w-7" />
        : <span className="font-bold text-xl text-foreground">{initial}</span>
      }
    </div>
  );
}
