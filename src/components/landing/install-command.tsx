'use client';

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { INSTALL_COMMAND } from './modes';

/** The one-line installer in a bar with a copy button. */
export function InstallCommand() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_COMMAND);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the command is on screen to select.
    }
  };
  return (
    <div className="flex max-w-2xl items-center gap-3 rounded-2xl border border-border bg-card py-2 pl-5 pr-2 shadow-xl">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-2 font-mono text-sm text-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <span className="select-none text-primary">$ </span>
        {INSTALL_COMMAND}
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? 'Copied the install command' : 'Copy the install command'}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {copied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}
