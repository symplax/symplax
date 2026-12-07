"use client";

import { useState, useEffect } from "react";
import { Menu, X, Sun, Moon } from "lucide-react";
import { useTheme } from "next-themes";
import { useAuth } from "@/context/AuthContext";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { ModeMenu } from "./mode-menu";

const navLinks = [
  { name: "Features", href: "/#features" },
  { name: "Pricing", href: "/pricing" },
  { name: "Docs", href: "/docs" },
  { name: "Changelog", href: "/changelog" },
];

// The bar's button: small, square-cornered, 36px tall, in the page's own foreground colour
// (white on the dark theme) so it never competes with the green.
const solid =
  "inline-flex h-9 items-center rounded-md bg-foreground px-3.5 text-sm font-medium text-background transition-colors hover:bg-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Navigation() {
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const { isAuthenticated } = useAuth();
  // The page you are on, so its link in the bar is the bright one.
  const pathname = usePathname();

  useEffect(() => {
    setMounted(true);
    const handleScroll = () => setIsScrolled(window.scrollY > 8);
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const toggleTheme = () => setTheme(theme === "dark" ? "light" : "dark");

  return (
    <header className="fixed inset-x-0 top-0 z-50">
      {/* The bar's background is its own layer. A blur on the header itself would make the phone menu's
          `fixed` sheet size itself to the 64px bar instead of the screen. */}
      <div
        aria-hidden
        className={`absolute inset-0 border-b transition-colors duration-300 ${
          isScrolled || isMobileMenuOpen
            ? "border-border bg-background/80 backdrop-blur-xl"
            : "border-transparent bg-transparent"
        }`}
      />
      {/* Same width and side padding as the page's sections, so the logo lines up with the headline. */}
      <nav className="relative mx-auto flex h-16 max-w-7xl items-center justify-between px-6 lg:px-12">
        <div className="flex items-center">
          <Link href="/" className="relative z-[60] flex items-center gap-2.5">
            <span className="relative h-7 w-7">
              <Image src="/symplax-icon.png" alt="Symplax Logo" fill sizes="28px" className="object-contain" priority />
            </span>
            <span className="font-display text-xl tracking-tight text-foreground">Symplax</span>
          </Link>

          {/* Beside the logo on a narrow screen. From 1024px up they sit in the middle of the bar, where there is room. */}
          <div className="ml-8 hidden items-center gap-1 md:flex lg:absolute lg:left-1/2 lg:ml-0 lg:-translate-x-1/2">
            {navLinks.map((link) => (
              <a
                key={link.name}
                href={link.href}
                aria-current={link.href === pathname ? "page" : undefined}
                className={`rounded-md px-3 py-2 text-sm transition-colors hover:text-foreground ${
                  link.href === pathname ? "text-foreground" : "text-muted-foreground"
                }`}
              >
                {link.name}
              </a>
            ))}
          </div>
        </div>

        {/* Wide screens */}
        <div className="hidden items-center gap-2 md:flex">
          {mounted && (
            <button
              type="button"
              onClick={toggleTheme}
              className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Toggle theme"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          )}
          {isAuthenticated ? (
            <Link href="/dashboard" className={solid}>Dashboard</Link>
          ) : (
            <Link href="/signup" className={solid}>Get started</Link>
          )}
          <div className="ml-1">
            <ModeMenu />
          </div>
        </div>

        {/* Phones: the profile avatar beside the menu button */}
        <div className="relative z-[60] flex items-center gap-1 md:hidden">
          <ModeMenu />
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="flex h-9 w-9 items-center justify-center rounded-md"
            aria-label="Toggle menu"
          >
            {isMobileMenuOpen ? <X className="h-5 w-5 text-foreground" /> : <Menu className="h-5 w-5 text-foreground" />}
          </button>
        </div>
      </nav>

      {/* Phone menu: a full-screen sheet under the bar */}
      <div
        className={`fixed inset-0 z-40 bg-background/95 backdrop-blur-xl transition-opacity duration-300 md:hidden ${
          isMobileMenuOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        <div className="flex h-full flex-col px-6 pb-32 pt-24">
          <div className="flex flex-1 flex-col gap-1">
            {navLinks.map((link) => (
              <a
                key={link.name}
                href={link.href}
                onClick={() => setIsMobileMenuOpen(false)}
                className="border-b border-border/60 py-4 font-display text-2xl text-foreground transition-colors hover:text-primary"
              >
                {link.name}
              </a>
            ))}
          </div>

          {/* Bottom padding above keeps these clear of the floating Buddy button. */}
          <div className="mt-auto space-y-4">
            {mounted && (
              <button
                type="button"
                onClick={toggleTheme}
                className="flex w-full items-center justify-between rounded-lg border border-border bg-card px-4 py-3"
              >
                <span className="text-sm font-medium text-foreground">Switch theme</span>
                {theme === "dark" ? <Sun className="h-4 w-4 text-muted-foreground" /> : <Moon className="h-4 w-4 text-muted-foreground" />}
              </button>
            )}
            <div className="flex gap-3">
              {isAuthenticated ? (
                <Link href="/dashboard" onClick={() => setIsMobileMenuOpen(false)} className={`${solid} h-12 flex-1 justify-center text-base`}>
                  Dashboard
                </Link>
              ) : (
                <Link href="/signup" onClick={() => setIsMobileMenuOpen(false)} className={`${solid} h-12 flex-1 justify-center text-base`}>
                  Get started
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
