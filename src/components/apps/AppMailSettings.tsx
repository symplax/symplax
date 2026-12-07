'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Send, Trash2, Mail, Pencil, Lock, MoreHorizontal } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * SMTP settings for one installed app, on that app's own page.
 *
 * Exists because Ghost needs seven environment variables before it can send a
 * single email, and nobody should be copying those out of a provider's docs.
 * The catalog declares which variables this image wants and the platform fills
 * them in - the same trade the managed database already makes.
 *
 * Per app rather than per account, deliberately: a blog and a newsletter tool
 * legitimately send as different addresses, often through different providers,
 * and one shared credential would mean changing a sender here silently changed
 * it everywhere.
 *
 * ## Shape
 *
 * Built to match the General card beside it - h-8 inputs, text-xs labels - and
 * the card itself is only ever a summary: sender, host, and the two actions.
 * The seven fields live in a modal.
 *
 * That is the third shape this took. It began as a permanent six-field form with
 * three paragraphs of prose and two tinted callouts, which made a solved problem
 * look unsolved every time the tab opened. Collapsing it helped, but editing
 * still expanded a form inline and pushed everything below it down the page. A
 * modal keeps the card one height whatever state it is in, which is what the
 * rest of this tab does.
 */

interface Summary {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  fromEmail: string;
  fromName: string | null;
  lastTestedAt: string | null;
  updatedAt: string;
}

/**
 * Host, port and username for the providers people actually use.
 *
 * All simple-icons, all monochrome, all 24x24 - checked against the Iconify API
 * rather than assumed, because this codebase has already been bitten by
 * `logos:ghost` turning out to be a 512x165 wordmark. `logos:mailgun` is the
 * same trap at 512x108.
 *
 * Postmark has no icon in any Iconify collection, so it gets a neutral mail
 * glyph. That reads as deliberate next to four other monochrome marks, where a
 * lone full-colour logo would just look like a mistake - which is also why the
 * full-colour `logos:` variants were passed over for the ones that do exist.
 */
const PRESETS: { label: string; host: string; port: number; user?: string; icon: string }[] = [
  { label: 'Resend', host: 'smtp.resend.com', port: 587, user: 'resend', icon: 'simple-icons:resend' },
  { label: 'Mailgun', host: 'smtp.mailgun.org', port: 587, icon: 'simple-icons:mailgun' },
  { label: 'SendGrid', host: 'smtp.sendgrid.net', port: 587, user: 'apikey', icon: 'simple-icons:sendgrid' },
  { label: 'Postmark', host: 'smtp.postmarkapp.com', port: 587, icon: 'tabler:mail' },
  { label: 'SES', host: 'email-smtp.us-east-1.amazonaws.com', port: 587, icon: 'simple-icons:amazonsimpleemailservice' },
];

const BLANK = {
  host: '',
  port: '587',
  secure: false,
  username: '',
  password: '',
  fromEmail: '',
  fromName: '',
};

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

interface Props {
  deploymentId: string;
  appName: string;
  /** True while a deploy is running, so nothing here invites a second one. */
  isBuilding?: boolean;
}

export function AppMailSettings({ deploymentId, appName, isBuilding }: Props) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [saved, setSaved] = useState<Summary | null>(null);
  const [form, setForm] = useState({ ...BLANK });
  const [testError, setTestError] = useState<string | null>(null);
  const [needsDeploy, setNeedsDeploy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  // Which exact values last passed a test, so saving them can carry the result.
  // Without this, the natural order - fill in, test, watch it arrive, save -
  // ended with the card saying "Not tested yet", because the test had run
  // against values that were not yet stored.
  const [verifiedFingerprint, setVerifiedFingerprint] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiCall<{ credential: Summary | null }>(`/marketplace/${deploymentId}/mail`);
      setSaved(res.credential);
      if (res.credential) {
        // Password deliberately absent - it never leaves the server, not even
        // masked. Blank here, and only sent when a new one is typed.
        setForm({
          host: res.credential.host,
          port: String(res.credential.port),
          secure: res.credential.secure,
          username: res.credential.username,
          password: '',
          fromEmail: res.credential.fromEmail,
          fromName: res.credential.fromName ?? '',
        });
      }
    } catch {
      // Nothing configured yet is the normal first visit, not an error.
    } finally {
      setLoading(false);
    }
  }, [deploymentId]);

  useEffect(() => {
    load();
  }, [load]);

  const applyPreset = (p: (typeof PRESETS)[number]) =>
    setForm((f) => ({
      ...f,
      host: p.host,
      port: String(p.port),
      secure: p.port === 465,
      username: p.user ?? f.username,
    }));

  const canSave = Boolean(
    form.host.trim() && form.username.trim() && form.fromEmail.trim() && form.password
  );

  // Every field that affects whether mail actually sends. Deliberately includes
  // the password: a test proves nothing about a credential set with a different
  // one.
  const fingerprint = [
    form.host.trim(),
    form.port,
    String(form.secure),
    form.username.trim(),
    form.password,
    form.fromEmail.trim(),
  ].join('|');

  const save = async () => {
    setSaving(true);
    setTestError(null);
    try {
      const res = await apiCall<{ credential: Summary }>(`/marketplace/${deploymentId}/mail`, {
        method: 'PUT',
        body: JSON.stringify({
          host: form.host.trim(),
          port: Number(form.port) || 587,
          secure: form.secure,
          username: form.username.trim(),
          password: form.password,
          fromEmail: form.fromEmail.trim(),
          fromName: form.fromName.trim() || null,
          // Only when these are the values that passed, so the stamp is never a
          // guess.
          verified: verifiedFingerprint === fingerprint,
        }),
      });
      setSaved(res.credential);
      setForm((f) => ({ ...f, password: '' }));
      setVerifiedFingerprint(null);
      setNeedsDeploy(true);
      setEditing(false);
      showToast.success('Mail settings saved', `Redeploy ${appName} to start using them.`);
    } catch (err: any) {
      showToast.error('Could not save', err?.message || 'Check the details and try again.');
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    setTestError(null);
    try {
      // Unsaved edits are tested as typed; otherwise the stored credentials are,
      // which is the "are these still working" case.
      const useForm = Boolean(form.password);
      const res = await apiCall<{ ok: boolean; error?: string; sentTo?: string }>(
        `/marketplace/${deploymentId}/mail/test`,
        {
          method: 'POST',
          body: JSON.stringify(
            useForm
              ? {
                  host: form.host.trim(),
                  port: Number(form.port) || 587,
                  secure: form.secure,
                  username: form.username.trim(),
                  password: form.password,
                  fromEmail: form.fromEmail.trim(),
                  fromName: form.fromName.trim() || null,
                }
              : {}
          ),
        }
      );

      if (res.ok) {
        showToast.success('Test email sent', `Check ${res.sentTo} — it should arrive within a minute.`);
        // Remembered so a save of these same values keeps the result.
        setVerifiedFingerprint(fingerprint);
        load();
      } else {
        // Kept on the page, not in a toast: it is usually the provider's own
        // words, and it should stay readable while the details are corrected.
        setTestError(res.error || 'The mail server rejected the message.');
      }
    } catch (err: any) {
      setTestError(err?.message || 'Could not reach the mail server.');
    } finally {
      setTesting(false);
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      await apiCall(`/marketplace/${deploymentId}/mail`, { method: 'DELETE' });
      setSaved(null);
      setForm({ ...BLANK });
      setConfirmRemove(false);
      setEditing(false);
      setVerifiedFingerprint(null);
      setNeedsDeploy(true);
      showToast.success('Mail settings removed');
    } catch (err: any) {
      showToast.error('Could not remove', err?.message || 'Please try again.');
    } finally {
      setRemoving(false);
    }
  };

  const field = (
    key: keyof typeof BLANK,
    label: string,
    props: React.ComponentProps<typeof Input> = {}
  ) => (
    <div className="min-w-0">
      <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">{label}</p>
      <Input
        value={String(form[key] ?? '')}
        onChange={(e) =>
          setForm((f) => {
            if (key !== 'port') return { ...f, [key]: e.target.value };
            const port = e.target.value.replace(/\D/g, '');
            // 465 means TLS from the first byte, anything else means STARTTLS.
            // Every provider above follows that, so deriving it removes a
            // decision nobody has a basis for making.
            return { ...f, port, secure: port === '465' };
          })
        }
        className="h-8 text-xs"
        {...props}
      />
    </div>
  );

  const statusChip = saved?.lastTestedAt ? (
    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-500">
      <Lock className="h-3 w-3" /> Tested {shortDate(saved.lastTestedAt)}
    </span>
  ) : saved ? (
    <span className="text-[10px] font-medium text-muted-foreground/60">Not tested yet</span>
  ) : (
    <span className="text-[10px] font-medium text-muted-foreground/60">Not set up</span>
  );

  const openEditor = () => {
    setTestError(null);
    setAdvanced(false);
    setEditing(true);
  };

  return (
    <>
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-4">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold text-foreground">Email sending</p>
            {!loading && statusChip}
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : saved ? (
          <div className="divide-y divide-border/60">
            <div className="flex items-center gap-3 px-5 py-4">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Mail className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-foreground">{saved.fromEmail}</p>
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  {saved.host}:{saved.port}
                </p>
              </div>
              {/* Everything in the menu, so the row is the fact and nothing
                  else. A settings card is read far more often than it is acted
                  on, and a visible button invites a click that is almost never
                  what someone came here to do.

                  The trade is that clicking an item closes the menu, so a slow
                  action would appear to do nothing - hence the inline
                  "Sending test…" beside the address while it runs. */}
              {testing && (
                <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Sending test…
                </span>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={sendTest} disabled={testing}>
                    <Send className="mr-2 h-4 w-4" /> Send test
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={openEditor} disabled={isBuilding}>
                    <Pencil className="mr-2 h-4 w-4" /> Edit settings
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setConfirmRemove(true)}
                    disabled={removing || isBuilding}
                    className="text-red-600 focus:text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" /> Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {testError && (
              <div className="px-5 py-3">
                <p className="text-[11px] font-medium text-destructive">Test failed</p>
                <p className="mt-1 break-words font-mono text-[10px] leading-relaxed text-muted-foreground">
                  {testError}
                </p>
              </div>
            )}

            {needsDeploy && (
              <div className="px-5 py-3">
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  Saved. {appName} picks this up on its next deploy.
                </p>
              </div>
            )}
          </div>
        ) : (
          /* Nothing set up. One sentence and one button, rather than a form
             sitting open on a tab that was opened for something else. */
          <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-relaxed text-muted-foreground">
              {appName} cannot send email yet, so member signups, password resets and
              newsletters will not go out.
            </p>
            <Button size="sm" onClick={openEditor} className="h-8 shrink-0 text-xs">
              Set up email
            </Button>
          </div>
        )}
      </div>

      {/* The seven fields, in a modal. Inline they pushed the whole tab down the
          page every time someone opened them, and the card changed height
          depending on state - which nothing else on this tab does. */}
      <Dialog open={editing} onOpenChange={(o) => { if (!o) { setEditing(false); load(); } }}>
        <DialogContent className="max-w-lg sm:rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base">
              {saved ? 'Edit email settings' : `Set up email for ${appName}`}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-5">
            <div>
              <p className="mb-2 text-[11px] font-medium text-muted-foreground">Provider</p>
              {/* A five-across tile grid rather than a row of text pills. Equal
                  widths mean the eye scans one column of names instead of
                  ragged pills, and it gives the marks room to be recognisable -
                  which is the whole point of having them. */}
              <div className="grid grid-cols-5 gap-1.5">
                {PRESETS.map((p) => {
                  const active = form.host === p.host;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => applyPreset(p)}
                      className={`flex flex-col items-center gap-1.5 rounded-xl border px-1 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                        active
                          ? 'border-primary/40 bg-primary/10 text-primary'
                          : 'border-border bg-muted/20 text-muted-foreground hover:bg-muted hover:text-foreground'
                      }`}
                    >
                      <Icon icon={p.icon} className="h-4 w-4" />
                      <span className="text-[10px] font-medium leading-none">{p.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Two groups rather than one block of six inputs: where the mail
                goes out through, then who it comes from. They are answered from
                different places - the first from a provider dashboard, the
                second from a decision about the site. */}
            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-muted-foreground/60">
                Connection
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {field('host', 'SMTP host', { placeholder: 'smtp.resend.com' })}
                {field('port', 'Port', { placeholder: '587', inputMode: 'numeric' })}
                {field('username', 'Username', { placeholder: 'resend' })}
                {field('password', saved ? 'Password (re-enter)' : 'Password', {
                  type: 'password',
                  placeholder: saved ? '••••••••' : 'SMTP password or API key',
                  autoComplete: 'new-password',
                })}
              </div>
            </div>

            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-muted-foreground/60">
                Sender
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {field('fromEmail', 'Send from', { placeholder: 'hello@yourdomain.com', type: 'email' })}
                {field('fromName', 'Sender name', { placeholder: appName })}
              </div>
              {/* Attached to the section it applies to rather than floating under
                  everything, so it reads as a note about the sender address. */}
              <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground/70">
                This domain needs SPF and DKIM with your provider or mail lands in spam. It does
                not have to match the app's own address.
              </p>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setAdvanced((a) => !a)}
                className="flex items-center gap-1 text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <Icon
                  icon={advanced ? 'tabler:chevron-down' : 'tabler:chevron-right'}
                  className="h-3 w-3"
                />
                Advanced
              </button>
              {advanced && (
                <label className="mt-2 flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    checked={form.secure}
                    onChange={(e) => setForm((f) => ({ ...f, secure: e.target.checked }))}
                    className="mt-0.5 h-3 w-3 accent-primary"
                  />
                  <span className="text-[10px] leading-relaxed text-muted-foreground">
                    Encrypt from the first byte. Set from the port — change it only if your
                    provider says to.
                  </span>
                </label>
              )}
            </div>

            {testError && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2.5">
                <p className="text-[11px] font-medium text-destructive">Test failed</p>
                <p className="mt-1 break-words font-mono text-[10px] leading-relaxed text-muted-foreground">
                  {testError}
                </p>
              </div>
            )}
          </div>

          <div className="mt-2 flex items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={testing || saving || !form.password}
              onClick={sendTest}
              className="h-8 text-xs"
            >
              {testing ? (
                <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
              ) : (
                <Send className="mr-1.5 h-3 w-3" />
              )}
              Send test
            </Button>
            <Button
              size="sm"
              disabled={!canSave || saving || isBuilding}
              onClick={save}
              className="h-8 text-xs"
            >
              {saving && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}
              Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmModal
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        variant="danger"
        title={`Remove ${appName}'s mail settings?`}
        description={
          <>
            {appName} will stop being able to send email from its next deploy: no member
            signups, password resets or newsletters.
            <br />
            <br />
            The variables already inside the running container stay there, so it keeps sending
            until you redeploy.
          </>
        }
        confirmText="Remove"
        loading={removing}
        onConfirm={remove}
      />
    </>
  );
}
