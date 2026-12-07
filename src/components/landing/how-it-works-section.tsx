"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";

const steps = [
  {
    number: "I",
    title: "Get a server",
    description: "Buy a VPS through Symplax, or connect one you already have. Either way takes under a minute.",
    filename: "Connect a Server",
    statusText: "Ready to connect",
    statusColor: "#10b981",
  },
  {
    number: "II",
    title: "We secure and provision",
    description: "SSH keys injected, firewall configured, Docker installed, monitoring agent deployed. All automatic.",
    filename: "provisioning.log",
    statusText: "Provisioning…",
    statusColor: "#f59e0b",
  },
  {
    number: "III",
    title: "Deploy and monitor",
    description: "Push from GitHub, monitor in real time, manage files and scale with confidence.",
    filename: "deploy.log",
    statusText: "Live",
    statusColor: "#10b981",
  },
];

const provisioningItems = [
  "Injecting SSH keys",
  "Configuring UFW firewall",
  "Installing Fail2Ban",
  "Installing Docker",
  "Starting monitoring agent",
];

const deployLines = [
  { time: "10:42:01", message: "Getting things ready" },
  { time: "10:42:04", message: "Building your app" },
  { time: "10:42:18", message: "Shipping to your server" },
  { time: "10:42:25", message: "Deployment successful" },
];

// Staggered per-character reveal reusing the existing code-char-reveal
// keyframes, so typed text feels like the rest of this panel's animations.
function TypedText({ text, startMs, mask = false }: { text: string; startMs: number; mask?: boolean }) {
  return (
    <>
      {text.split("").map((char, i) => (
        <span
          key={i}
          className="code-char-reveal"
          style={{ animationDelay: `${startMs + i * 25}ms` }}
        >
          {mask ? "•" : char}
        </span>
      ))}
    </>
  );
}

export function HowItWorksSection() {
  const [activeStep, setActiveStep] = useState(0);
  const [isVisible, setIsVisible] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const sectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setIsVisible(true);
      },
      { threshold: 0.1 }
    );

    if (sectionRef.current) observer.observe(sectionRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isPaused) return;
    const interval = setInterval(() => {
      setActiveStep((prev) => (prev + 1) % steps.length);
    }, 5000);
    return () => clearInterval(interval);
  }, [isPaused]);

  return (
    <section
      id="how-it-works"
      ref={sectionRef}
      className="relative py-24 lg:py-32 bg-background text-foreground overflow-hidden"
    >
      {/* Diagonal lines pattern - subtle */}
      <div className="absolute inset-0 opacity-[0.05] pointer-events-none">
        <div className="absolute inset-0" style={{
          backgroundImage: `repeating-linear-gradient(
            -45deg,
            transparent,
            transparent 40px,
            var(--foreground) 40px,
            var(--foreground) 41px
          )`
        }} />
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-6 lg:px-12">
        {/* Header */}
        <div className="mb-16 lg:mb-24">
          <h2
            className={`text-4xl lg:text-6xl font-display tracking-tight transition-all duration-700 text-foreground ${
              isVisible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4"
            }`}
          >
            From zero to production
            <br />
            <span className="text-primary">in 60 seconds.</span>
          </h2>
        </div>

        {/* Main content */}
        <div
          className="grid lg:grid-cols-2 gap-16 lg:gap-24"
          onMouseEnter={() => setIsPaused(true)}
          onMouseLeave={() => setIsPaused(false)}
        >
          {/* Steps */}
          <div className="space-y-4">
            {steps.map((step, index) => (
              <button
                key={step.number}
                type="button"
                onClick={() => setActiveStep(index)}
                className={`w-full text-left p-5 sm:p-8 rounded-2xl transition-all duration-500 group ${
                  activeStep === index 
                    ? "bg-card border border-border shadow-lg md:scale-[1.02]" 
                    : "opacity-40 hover:opacity-70 border border-transparent"
                }`}
              >
                <div className="flex items-start gap-4 sm:gap-6">
                  <span className={`w-10 sm:w-12 font-display text-2xl sm:text-3xl shrink-0 transition-colors duration-500 ${activeStep === index ? "text-primary" : "text-foreground"}`}>{step.number}</span>
                  <div className="flex-1 min-w-0">
                    <h3 className="text-xl sm:text-2xl lg:text-3xl font-display mb-2 sm:mb-3 truncate whitespace-normal">
                      {step.title}
                    </h3>
                    <p className="text-sm sm:text-base text-muted-foreground leading-relaxed">
                      {step.description}
                    </p>
                    
                    {/* Progress indicator */}
                    {activeStep === index && (
                      <div className="mt-4 sm:mt-6 h-1 bg-foreground/5 rounded-full overflow-hidden">
                        <div 
                          className="h-full bg-primary w-0"
                          style={{
                            animation: 'progress 5s linear forwards'
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>

          <div className="lg:sticky lg:top-32 self-start pt-4">
            <div className="bg-card border border-border rounded-2xl shadow-2xl overflow-hidden">
              {/* Window header */}
              <div className="px-6 py-4 border-b border-border/50 flex items-center justify-between bg-muted/30">
                <div className="flex gap-2">
                  <div className="w-3 h-3 rounded-full bg-foreground/10" />
                  <div className="w-3 h-3 rounded-full bg-foreground/10" />
                  <div className="w-3 h-3 rounded-full bg-foreground/10" />
                </div>
                <span className="text-xs font-mono text-muted-foreground">{steps[activeStep].filename}</span>
              </div>

              {/* Panel content \u2014 a minimal recreation of the real UI for this step */}
              <div key={activeStep} className="p-4 sm:p-8 text-sm min-h-[280px] bg-muted/20">
                {activeStep === 0 && (
                  <div className="space-y-4">
                    {[
                      { label: "Server name", value: "My Production VPS", startMs: 0 },
                      { label: "IP address or domain", value: "192.168.1.100", startMs: 500 },
                      { label: "Password", value: "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022", startMs: 1000, mask: false },
                    ].map((field) => (
                      <div key={field.label} className="space-y-1.5 item-reveal" style={{ animationDelay: `${field.startMs}ms` }}>
                        <label className="text-xs font-mono text-muted-foreground">{field.label}</label>
                        <div className="rounded-md border border-border bg-background px-3 py-2 font-mono text-sm">
                          <TypedText text={field.value} startMs={field.startMs + 200} />
                        </div>
                      </div>
                    ))}
                    <div
                      className="item-reveal mt-2 w-full rounded-md bg-primary px-4 py-2 text-center font-mono text-sm font-medium text-white"
                      style={{ animationDelay: "2000ms" }}
                    >
                      Connect Server
                    </div>
                  </div>
                )}

                {activeStep === 1 && (
                  <div className="space-y-4">
                    {provisioningItems.map((item, i) => (
                      <div
                        key={item}
                        className="item-reveal flex items-center gap-3 font-mono text-sm"
                        style={{ animationDelay: `${i * 700}ms` }}
                      >
                        <Check className="h-4 w-4 shrink-0 text-primary" />
                        <span className="text-muted-foreground">{item}</span>
                      </div>
                    ))}
                  </div>
                )}

                {activeStep === 2 && (
                  <div className="space-y-2.5">
                    {deployLines.map((line, i) => (
                      <div
                        key={line.time}
                        className="item-reveal flex items-center gap-3 font-mono text-sm"
                        style={{ animationDelay: `${i * 700}ms` }}
                      >
                        <span className="text-muted-foreground/40">[{line.time}]</span>
                        <span className={i === deployLines.length - 1 ? "text-primary" : "text-muted-foreground"}>
                          {line.message}{i === deployLines.length - 1 ? " \u2713" : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Status */}
              <div className="px-6 py-4 border-t border-border/50 flex items-center gap-3 bg-muted/30">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: steps[activeStep].statusColor, boxShadow: `0 0 8px ${steps[activeStep].statusColor}80` }}
                />
                <span className="text-xs font-mono text-muted-foreground">{steps[activeStep].statusText}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <style jsx>{`
        @keyframes progress {
          from { width: 0%; }
          to { width: 100%; }
        }
        
        .item-reveal {
          opacity: 0;
          transform: translateY(-6px);
          animation: itemReveal 0.4s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }

        @keyframes itemReveal {
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        .code-char-reveal {
          opacity: 0;
          filter: blur(8px);
          animation: charReveal 0.3s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        
        @keyframes charReveal {
          to {
            opacity: 1;
            filter: blur(0);
          }
        }
      `}</style>
    </section>
  );
}
