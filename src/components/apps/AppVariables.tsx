'use client';

import { useMemo, useState, type ClipboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, Database, Download, Eye, EyeOff, KeyRound, Loader2, Lock, Mail, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { hasBuildTimePrefix, protectionWarning } from '@/components/apps/EnvVarManager';
import { ENV_MASK } from '@/lib/env-mask';
import { showToast } from '@/lib/toast-utils';

type Protected = { key: string; kind: 'secret' | 'database' | 'mail' };

const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Not a login. Without these a password manager offers saved accounts on every value field. */
const NOT_A_LOGIN = { autoComplete: 'new-password', 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true } as const;

/** KEY=VALUE lines. Comments and blank lines are skipped, and `export ` is ignored. */
export function parseEnvBlock(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

function toEnvBlock(vars: Record<string, string>) {
  return Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n');
}

function IconAction({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={`flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${danger ? 'hover:bg-destructive/10 hover:text-destructive' : 'hover:bg-muted hover:text-foreground'}`}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

export function AppVariables({
  vars, savedVars, onChange, buildTimeKeys, onBuildTimeKeysChange, protectedKeys, valuesMasked, onRevealValue,
  saving, isBuilding, dirty, onSave, onSaveAndRedeploy, onDiscard, connectDatabase,
}: {
  vars: Record<string, string>;
  /** What the server holds, so unsaved changes can be counted. */
  savedVars: Record<string, string>;
  onChange: (vars: Record<string, string>) => void;
  buildTimeKeys: string[];
  onBuildTimeKeysChange: (keys: string[]) => void;
  protectedKeys: Protected[];
  /** The server sent placeholders, and each value is read one at a time through onRevealValue. */
  valuesMasked: boolean;
  onRevealValue: (name: string) => Promise<string>;
  saving: boolean;
  isBuilding: boolean;
  /** Variables or build settings differ from what is saved. */
  dirty: boolean;
  onSave: () => void;
  onSaveAndRedeploy: () => void;
  onDiscard: () => void;
  connectDatabase: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'build' | 'app'>('all');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newScope, setNewScope] = useState<'app' | 'build'>('app');
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editValue, setEditValue] = useState('');
  const [shown, setShown] = useState<Record<string, string>>({});
  const [revealing, setRevealing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const declared = useMemo(() => new Set(buildTimeKeys), [buildTimeKeys]);
  const isBuild = (name: string) => hasBuildTimePrefix(name) || declared.has(name);
  const protectionFor = (name: string) => protectedKeys.find((p) => p.key === name) ?? null;
  const isManaged = (name: string) => protectionFor(name)?.kind === 'mail';
  const isMasked = (name: string) => valuesMasked && vars[name] === ENV_MASK;

  const names = Object.keys(vars);
  const visible = names.filter((n) => {
    if (query && !n.toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (filter === 'build') return isBuild(n);
    if (filter === 'app') return !isBuild(n);
    return true;
  });

  const unsaved = useMemo(() => {
    const all = new Set([...Object.keys(vars), ...Object.keys(savedVars)]);
    return [...all].filter((k) => vars[k] !== savedVars[k]).length;
  }, [vars, savedVars]);

  const nameProblem = (name: string, except?: string) => {
    if (!VALID_NAME.test(name)) return 'Use letters, numbers and underscores, and do not start with a number.';
    if (name !== except && name in vars) return `${name} already exists.`;
    return null;
  };

  const closeAdd = () => { setAdding(false); setNewName(''); setNewValue(''); setNewScope('app'); };

  const addVariable = () => {
    const name = newName.trim();
    const problem = nameProblem(name);
    if (problem) return showToast.error('Could not add it', problem);
    onChange({ ...vars, [name]: newValue });
    if (newScope === 'build' && !hasBuildTimePrefix(name)) onBuildTimeKeysChange([...buildTimeKeys, name]);
    closeAdd();
  };

  /** A whole .env pasted into the add row becomes that many variables. */
  const pasteBlock = (e: ClipboardEvent) => {
    const text = e.clipboardData.getData('text');
    if (!text.includes('=')) return;
    const parsed = parseEnvBlock(text);
    if (Object.keys(parsed).length === 0) return;
    e.preventDefault();
    onChange({ ...vars, ...parsed });
    closeAdd();
  };

  const startEdit = (name: string) => {
    setEditing(name);
    setEditName(name);
    // A placeholder is not a value to edit. Leaving this empty keeps the current one.
    setEditValue(isMasked(name) ? (shown[name] ?? '') : vars[name]);
  };

  const saveEdit = () => {
    if (!editing) return;
    const name = editName.trim();
    const problem = nameProblem(name, editing);
    if (problem) return showToast.error('Could not save it', problem);
    const keepsPlaceholder = isMasked(editing) && !editValue;
    // Rebuilt rather than patched, so a renamed variable keeps its place in the list.
    const next = Object.fromEntries(Object.entries(vars).map(([k, v]) => (
      k === editing ? [name, keepsPlaceholder ? v : editValue] : [k, v]
    )));
    onChange(next);
    if (name !== editing && declared.has(editing)) {
      onBuildTimeKeysChange(buildTimeKeys.map((k) => (k === editing ? name : k)));
    }
    setShown(({ [editing]: _gone, ...rest }) => rest);
    setEditing(null);
  };

  const readValue = async (name: string) => {
    if (!isMasked(name)) return vars[name];
    if (shown[name] !== undefined) return shown[name];
    setRevealing(name);
    try {
      return await onRevealValue(name);
    } finally {
      setRevealing(null);
    }
  };

  const toggleShown = async (name: string) => {
    if (shown[name] !== undefined) {
      setShown(({ [name]: _gone, ...rest }) => rest);
      return;
    }
    try {
      const value = await readValue(name);
      setShown((prev) => ({ ...prev, [name]: value }));
    } catch { /* the caller has already said why */ }
  };

  const copyValue = async (name: string) => {
    try {
      await navigator.clipboard.writeText(await readValue(name));
      showToast.success('Copied', `${name} copied to clipboard`);
    } catch { /* the caller has already said why */ }
  };

  const remove = (name: string) => {
    const { [name]: _gone, ...rest } = vars;
    onChange(rest);
    if (declared.has(name)) onBuildTimeKeysChange(buildTimeKeys.filter((k) => k !== name));
  };

  const toggleBuild = (name: string) => {
    if (hasBuildTimePrefix(name)) return;
    onBuildTimeKeysChange(declared.has(name) ? buildTimeKeys.filter((k) => k !== name) : [...buildTimeKeys, name]);
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([toEnvBlock(vars)], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = '.env';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 150);
  };

  const rowIcon = (name: string) => {
    const kind = protectionFor(name)?.kind;
    if (kind === 'database') return <Database className="h-4 w-4" />;
    if (kind === 'mail') return <Mail className="h-4 w-4" />;
    if (kind === 'secret') return <KeyRound className="h-4 w-4" />;
    return <Lock className="h-4 w-4" />;
  };

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-col gap-2 border-b border-border p-3 lg:flex-row lg:items-center lg:justify-between sm:px-5">
        {names.length > 0 && (
          <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search variables..." className="h-9 pl-9 text-sm" />
            </div>
            <Select value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
              <SelectTrigger className="h-9 w-full text-sm sm:w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All variables</SelectItem>
                <SelectItem value="app">App only</SelectItem>
                <SelectItem value="build">App and build</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
          {connectDatabase}
          {!valuesMasked && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="group h-9 gap-1.5 text-xs">
                  Export <ChevronDown className="h-3.5 w-3.5 transition-transform duration-200 group-data-[state=open]:rotate-180" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem className="cursor-pointer" onClick={() => { navigator.clipboard.writeText(toEnvBlock(vars)); showToast.success('Copied', 'Variables copied to clipboard'); }}>
                  <Copy className="mr-2 h-4 w-4" /> Copy all
                </DropdownMenuItem>
                <DropdownMenuItem className="cursor-pointer" onClick={download}>
                  <Download className="mr-2 h-4 w-4" /> Download .env
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button size="sm" className="h-9 gap-1.5 text-xs" onClick={() => setAdding(true)}>
            <Plus className="h-3.5 w-3.5" /> New Variable
          </Button>
        </div>
      </div>

      {adding && (
        <div className="flex flex-col gap-2 border-b border-border bg-muted/20 p-3 sm:flex-row sm:items-center sm:px-5">
          <Input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onPaste={pasteBlock}
            onKeyDown={(e) => { if (e.key === 'Enter') addVariable(); if (e.key === 'Escape') closeAdd(); }}
            placeholder="KEY_NAME"
            className="h-9 font-mono text-xs sm:w-64"
          />
          <Input
            {...NOT_A_LOGIN}
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addVariable(); if (e.key === 'Escape') closeAdd(); }}
            placeholder="value"
            className="h-9 flex-1 font-mono text-xs"
          />
          <Select
            value={hasBuildTimePrefix(newName.trim()) ? 'build' : newScope}
            onValueChange={(v) => setNewScope(v as 'app' | 'build')}
            disabled={hasBuildTimePrefix(newName.trim())}
          >
            <SelectTrigger className="h-9 w-full text-xs sm:w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="app">App only</SelectItem>
              <SelectItem value="build">App and build</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex gap-2">
            <Button size="sm" className="h-9 flex-1 text-xs sm:flex-none" disabled={!newName.trim()} onClick={addVariable}>Add</Button>
            <Button variant="outline" size="sm" className="h-9 flex-1 text-xs sm:flex-none" onClick={closeAdd}>Cancel</Button>
          </div>
        </div>
      )}

      {names.length === 0 && !adding ? (
        <div className="px-4 py-12 text-center">
          <p className="text-sm font-medium text-foreground">No variables yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Add one, or paste a whole .env into New Variable.</p>
        </div>
      ) : visible.length === 0 && names.length > 0 ? (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">No variables match your search.</p>
      ) : (
        <div className="divide-y divide-border">
          {visible.map((name) => (
            editing === name ? (
              <div key={name} className="flex flex-col gap-2 bg-muted/20 p-3 sm:flex-row sm:items-center sm:px-5">
                <Input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="h-9 font-mono text-xs sm:w-64"
                />
                <Input
                  {...NOT_A_LOGIN}
                  autoFocus
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') setEditing(null); }}
                  placeholder={isMasked(name) ? 'Type a new value, or leave empty to keep it' : 'value'}
                  className="h-9 flex-1 font-mono text-xs"
                />
                <div className="flex gap-1">
                  <IconAction label="Keep this change" onClick={saveEdit}><Check className="h-4 w-4" /></IconAction>
                  <IconAction label="Cancel" onClick={() => setEditing(null)}><X className="h-4 w-4" /></IconAction>
                </div>
              </div>
            ) : (
              <div key={name} className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
                <div className="flex min-w-0 items-center gap-3 sm:w-72 sm:shrink-0">
                  <span className="shrink-0 text-muted-foreground">{rowIcon(name)}</span>
                  <span className="truncate font-mono text-sm text-foreground" title={name}>{name}</span>
                </div>
                <div className="min-w-0 flex-1 truncate pl-7 font-mono text-xs text-muted-foreground sm:pl-0">
                  {shown[name] !== undefined ? shown[name] || '(empty)' : '••••••••••••'}
                </div>
                <div className="flex items-center justify-between gap-3 pl-7 sm:justify-end sm:pl-0">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => toggleBuild(name)}
                        disabled={hasBuildTimePrefix(name)}
                        className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide transition-colors ${isBuild(name) ? 'border-primary/30 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'} ${hasBuildTimePrefix(name) ? 'cursor-help' : ''}`}
                      >
                        {isBuild(name) ? 'Build' : 'App'}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-64">
                      {hasBuildTimePrefix(name)
                        ? 'Passed to the build because of its name. Anyone using your site can see these values.'
                        : isBuild(name)
                          ? 'Passed to the build as well as the running app. Click to make it app only.'
                          : 'Only the running app gets this. Click to pass it to the build too.'}
                    </TooltipContent>
                  </Tooltip>
                  <div className="flex items-center">
                    <IconAction label={shown[name] !== undefined ? 'Hide value' : isMasked(name) ? 'Show value. This is recorded.' : 'Show value'} disabled={revealing === name} onClick={() => toggleShown(name)}>
                      {revealing === name ? <Loader2 className="h-4 w-4 animate-spin" /> : shown[name] !== undefined ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </IconAction>
                    <IconAction label={isMasked(name) ? 'Copy value. This is recorded.' : 'Copy value'} onClick={() => copyValue(name)}><Copy className="h-4 w-4" /></IconAction>
                    <IconAction label={isManaged(name) ? 'Managed from your mail settings' : 'Edit'} disabled={isManaged(name)} onClick={() => startEdit(name)}><Pencil className="h-4 w-4" /></IconAction>
                    <IconAction label="Remove" danger onClick={() => (protectionFor(name) ? setConfirmDelete(name) : remove(name))}><Trash2 className="h-4 w-4" /></IconAction>
                  </div>
                </div>
              </div>
            )
          ))}
        </div>
      )}

      {dirty && (
        <div className="flex flex-col gap-2 border-t border-border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <p className="text-sm text-muted-foreground">
            {unsaved > 0 ? `${unsaved} unsaved ${unsaved === 1 ? 'change' : 'changes'}` : 'Unsaved changes'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" className="h-9 text-xs" disabled={saving} onClick={onDiscard}>Discard</Button>
            <Button variant="outline" size="sm" className="h-9 text-xs" disabled={saving} onClick={onSave}>Save</Button>
            <Button size="sm" className="h-9 text-xs" disabled={saving || isBuilding} onClick={onSaveAndRedeploy}>
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Save & Redeploy
            </Button>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDelete)}
        onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}
        variant="danger"
        noPulse
        title={`Remove ${confirmDelete}?`}
        description={protectionWarning(protectionFor(confirmDelete ?? '')?.kind)}
        confirmText="Remove it"
        onConfirm={() => {
          if (confirmDelete) remove(confirmDelete);
          setConfirmDelete(null);
        }}
      />
    </div>
  );
}
