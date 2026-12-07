"use client";

import { useEffect, useState } from "react";

const testimonials = [
  {
    quote: "Finally a VPS tool that doesn't make me feel like I need a DevOps degree.",
    author: "Alex K.",
    role: "Freelance Developer",
    metric: "10x faster deployments",
  },
  {
    quote: "Connecting my first server took less than 2 minutes. The auto-hardening feature alone is worth it.",
    author: "Sarah M.",
    role: "CTO",
    metric: "40% more features shipped",
  },
  {
    quote: "We manage 12 client servers from one dashboard now. Game changer for our agency.",
    author: "David O.",
    role: "Agency Owner",
    metric: "99.99% uptime",
  },
  {
    quote: "The file explorer saved me so much time. No more SSH-ing in just to check a config file.",
    author: "James T.",
    role: "Backend Developer",
    metric: "Hours saved weekly",
  },
];

export function TestimonialsSection() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [isAnimating, setIsAnimating] = useState(false);

  useEffect(() => {
    const interval = setInterval(() => {
      setIsAnimating(true);
      setTimeout(() => {
        setActiveIndex((prev) => (prev + 1) % testimonials.length);
        setIsAnimating(false);
      }, 300);
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const activeTestimonial = testimonials[activeIndex];

  return (
    <section className="relative py-32 lg:py-48 border-t border-border/50 bg-background overflow-hidden">
      <div className="max-w-7xl mx-auto px-6 lg:px-12">
        {/* Section Label */}
        <div className="flex items-center gap-6 mb-20">
          <span className="font-mono text-xs tracking-[0.3em] text-muted-foreground uppercase font-bold">
            Testimonials
          </span>
          <div className="flex-1 h-px bg-border/50" />
          <span className="font-mono text-xs text-muted-foreground">
            {String(activeIndex + 1).padStart(2, "0")} <span className="mx-2 text-foreground/10">/</span> {String(testimonials.length).padStart(2, "0")}
          </span>
        </div>

        {/* Main Quote */}
        <div className="grid lg:grid-cols-12 gap-16 lg:gap-32">
          <div className="lg:col-span-8">
            <blockquote
              className={`transition-all duration-500 ${
                isAnimating ? "opacity-0 translate-y-4 blur-sm" : "opacity-100 translate-y-0 blur-0"
              }`}
            >
              <p className="font-display text-3xl sm:text-4xl md:text-5xl lg:text-7xl leading-[1.05] tracking-tight text-foreground break-words">
                &ldquo;{activeTestimonial.quote}&rdquo;
              </p>
            </blockquote>

            {/* Author */}
            <div
              className={`mt-16 flex items-center gap-8 transition-all duration-500 delay-100 ${
                isAnimating ? "opacity-0 translate-y-2" : "opacity-100 translate-y-0"
              }`}
            >
              <div className="w-20 h-20 rounded-2xl bg-card border border-border flex items-center justify-center shadow-xl">
                <span className="font-display text-3xl text-primary">
                  {activeTestimonial.author.charAt(0)}
                </span>
              </div>
              <div>
                <p className="text-xl font-bold text-foreground">{activeTestimonial.author}</p>
                <p className="text-muted-foreground mt-1 text-lg">
                  {activeTestimonial.role}
                </p>
              </div>
            </div>
          </div>

          {/* Metric Highlight */}
          <div className="lg:col-span-4 flex flex-col justify-center">
            <div
              className={`p-6 sm:p-10 bg-card border border-border rounded-2xl sm:rounded-[2rem] shadow-2xl transition-all duration-500 ${
                isAnimating ? "opacity-0 scale-95 blur-sm" : "opacity-100 scale-100 blur-0"
              }`}
            >
              <span className="font-mono text-[10px] tracking-[0.2em] text-primary uppercase block mb-6 font-bold">
                Key Result
              </span>
              <p className="font-display text-3xl md:text-4xl lg:text-5xl text-foreground leading-tight">
                {activeTestimonial.metric}
              </p>
            </div>

            {/* Navigation Dots */}
            <div className="flex gap-3 mt-12 px-2">
              {testimonials.map((_, idx) => (
                <button
                  key={idx}
                  onClick={() => {
                    if (activeIndex === idx) return;
                    setIsAnimating(true);
                    setTimeout(() => {
                      setActiveIndex(idx);
                      setIsAnimating(false);
                    }, 300);
                  }}
                  className={`h-1.5 rounded-full transition-all duration-500 ${
                    idx === activeIndex
                      ? "w-12 bg-primary shadow-[0_0_12px_hsl(var(--primary)/0.4)]"
                      : "w-3 bg-foreground/10 hover:bg-foreground/20"
                  }`}
                  aria-label={`Go to testimonial ${idx + 1}`}
                />
              ))}
            </div>
          </div>
        </div>

      </div>
    </section>
  );
}
