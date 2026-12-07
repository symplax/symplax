'use client';

import React, { useState, useEffect } from 'react';
import { Trash2, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { ENV_MASK } from '@/lib/env-mask';

/**
 * Prefixes that frontend frameworks compile into the browser bundle, which are
 * the ones the builder also passes to `docker build`.
 *
 * A deliberate second copy of the server's list in build-args.ts. This one only
 * decides whether a label is drawn, so if the two ever drift the badge is wrong
 * while the build is unaffected. Importing across the API boundary to keep one
 * copy would cost more than the label is worth.
 */
const BUILD_TIME_PREFIXES = [
  'NEXT_PUBLIC_', 'VITE_', 'REACT_APP_', 'NUXT_PUBLIC_',
  'PUBLIC_', 'GATSBY_', 'EXPO_PUBLIC_', 'VUE_APP_',
];

export function hasBuildTimePrefix(name: string): boolean {
  return BUILD_TIME_PREFIXES.some((p) => name.startsWith(p));
}

interface EnvVar {
  id: string;
  name: string;
  value: string;
  /** The value is the server's placeholder: it has not been read, and saving keeps it as it is. */
  masked?: boolean;
}

interface EnvVarManagerProps {
  initialVars?: Record<string, string>;
  onChange: (vars: Record<string, string>) => void;
  hideHeader?: boolean;
  onAddRef?: (fn: () => void) => void;
  /**
   * Variables this app has declared it needs during the build.
   *
   * The prefixes above are a guess that is right for the frameworks they name
   * and silent about everything else: a build can need SENTRY_AUTH_TOKEN or
   * API_BASE just as much, and no prefix says so. A declaration is the answer
   * rather than the guess, and an import fills it in from what the source
   * platform already stated.
   */
  buildTimeKeys?: string[];
  onBuildTimeKeysChange?: (keys: string[]) => void;
  /**
   * The server sent every value masked, because this viewer is not an owner or admin.
   * Each row then shows the placeholder, and the eye reads that one value through
   * onRevealValue instead of toggling what is already here.
   */
  valuesMasked?: boolean;
  /** Reads one value from the server. It is recorded there, which is why it is a request and not a toggle. */
  onRevealValue?: (name: string) => Promise<string>;
  /**
   * Keys that break the app if deleted, with the reason. Supplied by the server,
   * which owns the catalog, rather than guessed from the key's name.
   *
   * `secret` is unrecoverable - an encryption key nothing holds a copy of.
   * `database` is recoverable from the Databases page, but nothing here will put
   * it back automatically.
   */
  protectedKeys?: { key: string; kind: 'secret' | 'database' | 'mail' }[];
}

export default function EnvVarManager({ initialVars = {}, onChange, hideHeader = false, onAddRef, protectedKeys = [], buildTimeKeys = [], valuesMasked = false, onRevealValue, onBuildTimeKeysChange }: EnvVarManagerProps) {
  const declared = new Set(buildTimeKeys);
  /** Prefixed or declared: both mean the build gets it. */
  const isBuildTimeVar = (name: string) => hasBuildTimePrefix(name) || declared.has(name);
  /** A prefix cannot be switched off, so only declarations are toggleable. */
  const canToggleBuild = (name: string) =>
    Boolean(onBuildTimeKeysChange) && !!name.trim() && !hasBuildTimePrefix(name);
  const toggleBuild = (name: string) => {
    if (!onBuildTimeKeysChange) return;
    onBuildTimeKeysChange(
      declared.has(name) ? buildTimeKeys.filter((k) => k !== name) : [...buildTimeKeys, name],
    );
  };
  const [vars, setVars] = useState<EnvVar[]>([]);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<EnvVar | null>(null);
  const protectionFor = (name: string) => protectedKeys.find((p) => p.key === name.trim()) ?? null;

  // 'mail' is the only protection that is genuinely read-only. 'secret' and
  // 'database' are dangerous to remove but still the user's to change; mail vars
  // are rewritten from their saved SMTP settings on every deploy, so an edit
  // here would be silently reverted. Disabling the field is more honest than
  // accepting a change that cannot stick.
  const isManaged = (name: string) => protectionFor(name)?.kind === 'mail';

  const [revealing, setRevealing] = useState<string | null>(null);

  // A masked row has no value to show, so the eye asks the server for it. The server
  // records the request. Once read, the row is an ordinary one: editable, and saved
  // as typed.
  const revealMasked = async (row: EnvVar) => {
    if (!onRevealValue || !row.name.trim() || revealing) return;
    setRevealing(row.id);
    try {
      const value = await onRevealValue(row.name.trim());
      setVars((prev) => prev.map((v) => (v.id === row.id ? { ...v, value, masked: false } : v)));
      setRevealed((prev) => new Set(prev).add(row.id));
    } catch {
      // The caller has already said why.
    } finally {
      setRevealing(null);
    }
  };

  // Typing into a masked row replaces the placeholder rather than appending to it,
  // so overwriting a value never needs it to be read first.
  const editValue = (row: EnvVar, typed: string) => {
    if (!row.masked) return updateRow(row.id, 'value', typed);
    setVars((prev) => prev.map((v) => (v.id === row.id ? { ...v, value: typed.split('\u2022').join(''), masked: false } : v)));
  };

  const toggleReveal = (id: string) => setRevealed(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  // Initialize from props
  useEffect(() => {
    const initialList: EnvVar[] = Object.entries(initialVars).map(([name, value]) => ({
      id: Math.random().toString(36).substr(2, 9),
      name,
      value,
      masked: valuesMasked && value === ENV_MASK,
    }));
    if (initialList.length === 0) {
      initialList.push({ id: 'initial', name: '', value: '' });
    }
    setVars(initialList);
  }, []); // Only once on mount

  // Use a ref for the callback to prevent the infinite loop if the parent provides an unstable function
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  // Sync back to parent
  useEffect(() => {
    const result: Record<string, string> = {};
    vars.forEach((v) => {
      if (v.name.trim()) {
        result[v.name.trim()] = v.value;
      }
    });

    // Call the stable ref instead of the prop directly
    onChangeRef.current(result);
  }, [vars]); // Only depend on vars

  const addRow = () => {
    setVars(prev => [...prev, { id: Math.random().toString(36).substr(2, 9), name: '', value: '' }]);
  };

  useEffect(() => { onAddRef?.(addRow); }, []);

  const removeRow = (id: string) => {
    const newVars = vars.filter((v) => v.id !== id);
    if (newVars.length === 0) {
      newVars.push({ id: Math.random().toString(36).substr(2, 9), name: '', value: '' });
    }
    setVars(newVars);
  };

  const updateRow = (id: string, field: 'name' | 'value', value: string) => {
    setVars(vars.map((v) => (v.id === id ? { ...v, [field]: value } : v)));
  };

  const handlePaste = (id: string, e: React.ClipboardEvent) => {
    const pastedText = e.clipboardData.getData('text');
    if (pastedText.includes('=') || pastedText.includes('\n')) {
      e.preventDefault();

      const lines = pastedText.split('\n');
      const newParsedVars: EnvVar[] = [];

      lines.forEach((line) => {
        const [k, ...v] = line.split('=');
        if (k && v.length) {
          newParsedVars.push({
            id: Math.random().toString(36).substr(2, 9),
            name: k.trim(),
            value: v.join('=').trim(),
          });
        }
      });

      if (newParsedVars.length > 0) {
        // Find position of the current row and replace it or append
        const currentIndex = vars.findIndex((v) => v.id === id);
        const updatedVars = [...vars];
        updatedVars.splice(currentIndex, 1, ...newParsedVars);
        setVars(updatedVars);
      }
    }
  };

  return (
    <div className="space-y-4">
      {!hideHeader && (
        <div className="flex items-center justify-between">
          <Label className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
            Environment Variables
          </Label>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm"
              className="h-7 px-2.5 text-[10px] bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-400"
              onClick={addRow}>
              Add Variable
            </Button>
          </div>
        </div>
      )}

      <div className="scrollbar-thin max-h-[400px] space-y-2 overflow-y-auto pr-1">
        {vars.map((v) => (
          <div key={v.id} className="group flex items-center gap-2">
            <div className="grid flex-1 grid-cols-2 gap-2">
              <div className="relative">
                <Input
                  placeholder="VARIABLE_NAME"
                  value={v.name}
                  readOnly={isManaged(v.name)}
                  onChange={(e) => updateRow(v.id, 'name', e.target.value)}
                  onPaste={(e) => handlePaste(v.id, e)}
                  title={isManaged(v.name) ? 'Managed by Symplax from your mail settings' : undefined}
                  className={`h-9 bg-background/50 font-mono text-xs focus-visible:ring-1 focus-visible:ring-primary/20 ${isBuildTimeVar(v.name) ? 'pr-14' : ''} ${isManaged(v.name) ? 'cursor-not-allowed opacity-60' : ''}`}
                />
                {/* The badge is the control. A prefixed name is build-time by
                    convention and says so; anything else can be told to be,
                    which is the only way to say "my build needs this" about a
                    variable that is not called NEXT_PUBLIC_something. */}
                {isBuildTimeVar(v.name) ? (
                  <button
                    type="button"
                    disabled={!canToggleBuild(v.name)}
                    onClick={() => canToggleBuild(v.name) && toggleBuild(v.name)}
                    title={
                      hasBuildTimePrefix(v.name)
                        ? 'Available while your app is built, so frameworks like Next.js and Vite can read it. Values with these prefixes are visible to anyone using your site.'
                        : 'Passed to the build because this app declares it. Click to stop passing it.'
                    }
                    className={`absolute right-2 top-1/2 -translate-y-1/2 rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-primary ${
                      canToggleBuild(v.name) ? 'cursor-pointer hover:bg-primary/20' : 'cursor-help'
                    }`}
                  >
                    Build
                  </button>
                ) : canToggleBuild(v.name) ? (
                  <button
                    type="button"
                    onClick={() => toggleBuild(v.name)}
                    title="Pass this to the build as well as the running app. Needed when a build reads it, such as a Sentry token or an API base URL."
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded border border-dashed border-border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-muted-foreground/60 opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
                  >
                    Build
                  </button>
                ) : null}
              </div>
              <div className="relative">
                <Input
                  placeholder="value"
                  // Masked with CSS, never type="password": any password field makes
                  // Chrome offer to save the variable as a login when the form goes.
                  type="text"
                  style={revealed.has(v.id) ? undefined : { WebkitTextSecurity: 'disc' } as React.CSSProperties}
                  spellCheck={false}
                  // Not a login. Without these the browser offers saved Symplax
                  // accounts on every value field, and a password manager will
                  // happily write one into an app's config.
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  data-bwignore
                  value={v.value}
                  readOnly={isManaged(v.name)}
                  onChange={(e) => editValue(v, e.target.value)}
                  onPaste={(e) => handlePaste(v.id, e)}
                  title={isManaged(v.name) ? 'Managed by Symplax from your mail settings' : undefined}
                  className={`h-9 bg-background/50 font-mono text-xs focus-visible:ring-1 focus-visible:ring-primary/20 pr-8 ${isManaged(v.name) ? 'cursor-not-allowed opacity-60' : ''}`}
                />
                <button
                  type="button"
                  onClick={() => (v.masked ? revealMasked(v) : toggleReveal(v.id))}
                  disabled={revealing === v.id}
                  title={v.masked ? 'Reveal this value. The reveal is recorded.' : undefined}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                >
                  {revealed.has(v.id)
                    ? <EyeOff className="h-3.5 w-3.5" />
                    : <Eye className="h-3.5 w-3.5" />
                  }
                </button>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 text-muted-foreground transition-opacity hover:bg-destructive/10 hover:text-destructive"
              onClick={() => (protectionFor(v.name) ? setConfirmDelete(v) : removeRow(v.id))}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
      </div>

      <ConfirmModal
        open={Boolean(confirmDelete)}
        onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}
        variant="danger"
        noPulse
        title={`Remove ${confirmDelete?.name}?`}
        description={protectionWarning(protectionFor(confirmDelete?.name ?? '')?.kind)}
        confirmText="Remove it"
        onConfirm={() => {
          if (confirmDelete) removeRow(confirmDelete.id);
          setConfirmDelete(null);
        }}
      />
    </div>
  );
}

/** Why removing a variable the app depends on needs a second thought. */
export function protectionWarning(kind?: 'secret' | 'database' | 'mail') {
  if (kind === 'mail') {
    return (
      <>
        This is one of your mail settings, and Symplax puts it back on the
        next deploy from the SMTP details saved in your account. Removing it
        here only stops this app sending until then.
        <br />
        <br />
        To stop it for good, remove the SMTP settings in Settings instead.
      </>
    );
  }
  if (kind === 'database') {
    return (
      <>
        This is how your app reaches its managed database. Removing it will
        stop the app connecting on its next deploy. You can connect the
        database again from this tab.
      </>
    );
  }
  return (
    <>
      This is a key your app encrypts its stored data with. Removing it is
      not something Symplax can undo: nothing holds another copy, and
      anything already encrypted with it may become unreadable even though
      the data is still there.
      <br />
      <br />
      Only continue if you are deliberately replacing it and know what that
      means for existing data.
    </>
  );
}
