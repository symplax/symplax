"use client";

import { useEffect, useState, useRef } from "react";
import { Icon } from "@iconify/react";

const integrations = [
  // Cloud Providers
  { name: "DigitalOcean",  category: "Cloud Provider",   icon: "logos:digital-ocean",       color: undefined },
  { name: "Hetzner",       category: "Cloud Provider",   icon: "simple-icons:hetzner",       color: "#D50C2D" },
  { name: "Linode",        category: "Cloud Provider",   icon: "logos:linode",                color: undefined },
  { name: "AWS",           category: "Cloud Provider",   icon: "logos:aws",                   color: undefined },
  { name: "Vultr",         category: "Cloud Provider",   icon: "simple-icons:vultr",          color: "#007BFC" },
  { name: "Contabo",       category: "Cloud Provider",   icon: "mdi:server",                  color: "#6366f1" },
  // Source control
  { name: "GitHub",        category: "Version Control",  icon: "mdi:github",                  color: undefined },
  // Runtime & frameworks
  { name: "Node.js",       category: "Runtime",          icon: "logos:nodejs-icon",           color: undefined },
  { name: "Next.js",       category: "Framework",        icon: "logos:nextjs-icon",           color: undefined },
  { name: "React",         category: "Framework",        icon: "logos:react",                 color: undefined },
  { name: "NestJS",        category: "Framework",        icon: "logos:nestjs",                color: undefined },
  { name: "Nuxt",          category: "Framework",        icon: "logos:nuxt-icon",              color: undefined },
  { name: "Python",        category: "Runtime",          icon: "logos:python",                color: undefined },
  { name: "Go",            category: "Runtime",          icon: "logos:go",                    color: undefined },
  { name: "Rust",          category: "Runtime",          icon: "logos:rust",                  color: undefined },
  { name: "Ruby",          category: "Runtime",          icon: "logos:ruby",                  color: undefined },
  { name: "Java",          category: "Runtime",          icon: "logos:java",                  color: undefined },
  { name: "PHP",           category: "Runtime",          icon: "logos:php",                   color: undefined },
  { name: "Laravel",       category: "Framework",        icon: "logos:laravel",               color: undefined },
  // Infrastructure
  { name: "Docker",        category: "Container",        icon: "logos:docker-icon",           color: undefined },
  { name: "Nginx",         category: "Web Server",       icon: "logos:nginx",                 color: undefined },
  { name: "Let's Encrypt", category: "SSL / TLS",        icon: "simple-icons:letsencrypt",    color: "#003A70" },
  // Databases
  { name: "PostgreSQL",    category: "Database",         icon: "logos:postgresql",            color: undefined },
  { name: "MySQL",         category: "Database",         icon: "logos:mysql-icon",            color: undefined },
  { name: "MariaDB",       category: "Database",         icon: "logos:mariadb-icon",          color: undefined },
  { name: "MongoDB",       category: "Database",         icon: "logos:mongodb-icon",          color: undefined },
  { name: "Redis",         category: "Database",         icon: "logos:redis",                 color: undefined },
  { name: "Valkey",        category: "Database",         icon: "selfhst:valkey",              color: undefined },
  { name: "ClickHouse",    category: "Database",         icon: "simple-icons:clickhouse",     color: "#FFCC01" },
];

export function IntegrationsSection() {
  const [isVisible, setIsVisible] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) setIsVisible(true); },
      { threshold: 0.1 }
    );
    if (sectionRef.current) observer.observe(sectionRef.current);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="integrations" ref={sectionRef} className="relative py-24 lg:py-32 overflow-hidden">
      <div className="max-w-7xl mx-auto px-6 lg:px-12">
        <div
          className={`text-center max-w-3xl mx-auto mb-16 lg:mb-24 transition-all duration-700 ${
            isVisible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-8"
          }`}
        >
          <h2 className="text-4xl lg:text-6xl font-display tracking-tight mb-6">
            Works with everything
            <br />
            <span className="text-primary">you already use.</span>
          </h2>
          <p className="text-xl text-muted-foreground">
            Any cloud provider, any language, any database. Connect your entire stack in minutes.
          </p>
        </div>
      </div>

      {/* Forward row - auto-scrolls, but draggable/scrollable by the user too */}
      <div className="mb-6">
        <DraggableMarqueeRow items={integrations} direction="forward" />
      </div>

      {/* Reverse row */}
      <div className="pb-16">
        <DraggableMarqueeRow items={[...integrations].reverse()} direction="reverse" />
      </div>
    </section>
  );
}

// Auto-scrolls at a steady pace like the old CSS marquee, but is a real
// overflow-x container underneath - so users can grab/drag it (mouse),
// swipe it (touch), or scroll it (trackpad) instead of only watching it
// glide past. Auto-scroll pauses on hover/drag/touch and resumes shortly
// after the user lets go.
function DraggableMarqueeRow({
  items,
  direction,
}: {
  items: typeof integrations;
  direction: "forward" | "reverse";
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const isPausedRef = useRef(false);
  const isDraggingRef = useRef(false);
  const dragStartXRef = useRef(0);
  const dragStartScrollRef = useRef(0);
  const resumeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const halfWidth = () => el.scrollWidth / 2;
    el.scrollLeft = direction === "forward" ? 0 : halfWidth();

    const SPEED_PX_PER_FRAME = 0.6;
    let frameId: number;

    const tick = () => {
      if (!isPausedRef.current && !isDraggingRef.current) {
        if (direction === "forward") {
          el.scrollLeft += SPEED_PX_PER_FRAME;
          if (el.scrollLeft >= halfWidth()) el.scrollLeft -= halfWidth();
        } else {
          el.scrollLeft -= SPEED_PX_PER_FRAME;
          if (el.scrollLeft <= 0) el.scrollLeft += halfWidth();
        }
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [direction]);

  const scheduleResume = (delayMs = 1200) => {
    if (resumeTimeoutRef.current) clearTimeout(resumeTimeoutRef.current);
    resumeTimeoutRef.current = setTimeout(() => { isPausedRef.current = false; }, delayMs);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    isDraggingRef.current = true;
    isPausedRef.current = true;
    if (resumeTimeoutRef.current) clearTimeout(resumeTimeoutRef.current);
    dragStartXRef.current = e.clientX;
    dragStartScrollRef.current = el.scrollLeft;
    el.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || !scrollRef.current) return;
    scrollRef.current.scrollLeft = dragStartScrollRef.current - (e.clientX - dragStartXRef.current);
  };

  const endDrag = () => {
    isDraggingRef.current = false;
    scheduleResume();
  };

  return (
    <div
      ref={scrollRef}
      className="no-scrollbar flex cursor-grab gap-5 overflow-x-auto select-none active:cursor-grabbing"
      onMouseEnter={() => { isPausedRef.current = true; }}
      onMouseLeave={() => {
        if (isDraggingRef.current) { endDrag(); return; }
        scheduleResume(0);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onTouchStart={() => { isPausedRef.current = true; }}
      onTouchEnd={() => scheduleResume()}
    >
      {[...Array(2)].map((_, setIndex) => (
        <div key={setIndex} className="flex shrink-0 gap-5">
          {items.map((item) => (
            <IntegrationCard key={`${item.name}-${direction}-${setIndex}`} item={item} />
          ))}
        </div>
      ))}
    </div>
  );
}

function IntegrationCard({ item }: { item: typeof integrations[number] }) {
  return (
    <div className="shrink-0 flex flex-col gap-3 px-6 py-5 bg-card border border-border rounded-2xl shadow-md hover:border-primary/30 transition-all duration-300 group min-w-[148px]">
      <Icon
        icon={item.icon}
        width={32}
        height={32}
        style={item.color ? { color: item.color } : undefined}
        className={item.color ? undefined : "text-foreground"}
      />
      <div>
        <div className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
          {item.name}
        </div>
        <div className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground mt-0.5">
          {item.category}
        </div>
      </div>
    </div>
  );
}
