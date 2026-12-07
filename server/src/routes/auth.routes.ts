import { Router } from 'express';
import { signupDecision, requiresEmailVerification, isSelfHosted } from '../lib/instance';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { generateToken } from '../lib/jwt';
import { authenticate, AuthRequest, invalidateSessionCacheForUser } from '../middleware/auth';
import { uploadToCloudinary } from '../lib/cloudinary';
import zxcvbn from 'zxcvbn';
import { detectCurrency } from '../lib/geo';
import {
  applyCurrencySignal,
  currencyFromTimezone,
  type Currency,
} from '../services/currency.service';
import { Octokit } from '@octokit/rest';
import { sendEmail } from '../lib/email';
import { getOTPTemplate, getWelcomeTemplate, getSecurityOTPTemplate, getEmailVerificationTemplate } from '../templates/email-templates';
import crypto from 'crypto';
import { audit } from '../lib/audit';
import { domainHasMx } from '../lib/mx-check';
import { cloud } from '../cloud';
import { getEffectivePlan } from '../lib/effective-plan';

/** Helper to compute a consistent security score based on 4 signals */
const computeSecurityScore = (user: {
  createdAt: Date;
  passwordChangedAt: Date | null;
  passwordStrength: number;
  avatar: string | null;
  sshKeys: { id: string }[];
}): 'Weak' | 'Good' | 'Strong' => {
  let scoreValue = 0;

  // 1. Password Age (+2)
  if (user.passwordChangedAt) {
    const daysSinceChange = (Date.now() - user.passwordChangedAt.getTime()) / (24 * 60 * 60 * 1000);
    if (daysSinceChange <= 90) scoreValue += 2;
    else scoreValue += 1;
  } else {
    const accountAgeDays = (Date.now() - user.createdAt.getTime()) / (24 * 60 * 60 * 1000);
    if (accountAgeDays < 30) scoreValue += 2;
  }

  // 2. Password Strength (+2)
  if (user.passwordStrength >= 3) scoreValue += 2;
  else if (user.passwordStrength >= 2) scoreValue += 1;

  // 3. Avatar (+1)
  if (user.avatar) scoreValue += 1;

  // 4. SSH Keys (+1)
  if (user.sshKeys.length > 0) scoreValue += 1;

  if (scoreValue >= 5) return 'Strong';
  if (scoreValue >= 3) return 'Good';
  return 'Weak';
};

// Multer: memory storage, 5 MB image-only limit
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Only image files are allowed'));
    }
    cb(null, true);
  },
});

const router = Router();

// Validation schemas
const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(2),
  // Sent by the signup form from the browser's own clock. Optional so an older
  // client, or a caller that is not the web app, still registers fine and falls
  // back to the IP guess.
  timezone: z.string().max(64).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

// ── GET /auth/detect-currency - guest currency detection ────────────────────
// Public (pre-signup) equivalent of the same detectCurrency() call /register
// makes. Exists so CurrencyContext.tsx stops calling ipapi.co directly from
// the browser - that's the exact unreliable external API this local geoip
// lookup replaced server-side; the frontend never got the same fix and was
// still silently defaulting every guest to USD whenever ipapi.co rate-limited.
router.get('/detect-currency', async (req, res) => {
  // Timezone first, IP only as a fallback. The device clock is the better
  // signal for the case that actually breaks: Starlink puts every customer on
  // a US-registered IP while leaving their clock on Africa/Lagos, so IP alone
  // quotes a Nigerian developer in dollars.
  const fromZone = currencyFromTimezone(
    typeof req.query.timezone === 'string' ? req.query.timezone : null
  );
  if (fromZone) return res.json({ currency: fromZone, source: 'timezone' });

  const currency = await detectCurrency(req.ip);
  res.json({ currency, source: 'ip' });
});

// ── PATCH /auth/currency - the customer's own choice ────────────────────────
//
// Outranks every inference, and needs to exist at all because there was no way
// for anyone to correct a bad guess: currency was written once at signup and
// CurrencyContext deliberately lets the account value win over the cookie, so a
// misdetected user was stuck in the wrong currency permanently.
router.patch('/currency', authenticate, async (req: AuthRequest, res) => {
  try {
    const { currency } = z
      .object({ currency: z.enum(['NGN', 'USD']) })
      .parse(req.body);

    const userId = req.user!.userId;
    const user = await (prisma.user as any).findUnique({
      where: { id: userId },
      select: { currency: true, walletBalance: true, walletCurrency: true },
    });
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (user.currency === currency) {
      return res.json({ success: true, currency, changed: false });
    }

    // Refused while the wallet holds money, and this is the one hard guard.
    // walletCurrency is locked on first top-up precisely because a balance read
    // in the wrong currency is a real-money bug: ₦5,000 reinterpreted as $5,000
    // is not a display glitch. Emptying the wallet first is the only safe
    // ordering, and that is a decision for a human, not something to automate
    // behind a settings toggle.
    if (Number(user.walletBalance) > 0) {
      return res.status(409).json({
        error:
          'Your wallet still has a balance, which is held in ' +
          (user.walletCurrency || user.currency) +
          '. Spend it or contact support before switching currency.',
        code: 'WALLET_NOT_EMPTY',
        walletCurrency: user.walletCurrency || user.currency,
      });
    }

    const result = await applyCurrencySignal(userId, currency as Currency, 'user');

    // Cleared alongside the balance check above: with the wallet empty there is
    // nothing for the old lock to protect, and leaving it set would send the
    // next top-up to the previous currency and be refused by
    // confirmWalletTopup's mismatch guard.
    if (user.walletCurrency && user.walletCurrency !== currency) {
      await (prisma.user as any).update({
        where: { id: userId },
        data: { walletCurrency: null },
      });
    }

    audit({
      userId,
      action: 'currency_changed',
      status: 'success',
      message: `Customer switched currency to ${currency}`,
      ipAddress: req.ip,
    });

    res.json({ success: true, currency: result.currency, changed: result.changed });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Currency change error:', error);
    res.status(500).json({ error: 'Failed to change currency' });
  }
});

// ── POST /auth/currency/timezone - background correction from the browser ────
//
// Reported by the dashboard on load rather than collected at signup, which is
// what lets it reach the two groups a signup-time field cannot: everyone who
// registered before this existed, and anyone who signs in through GitHub, whose
// OAuth callback has no browser to ask. Applied only when nothing better has
// decided, so it can never override a choice or a payment.
router.post('/currency/timezone', authenticate, async (req: AuthRequest, res) => {
  try {
    const { timezone } = z.object({ timezone: z.string().max(64) }).parse(req.body);
    const implied = currencyFromTimezone(timezone);
    if (!implied) return res.json({ applied: false, reason: 'unrecognised_timezone' });

    const result = await applyCurrencySignal(req.user!.userId, implied, 'timezone');
    res.json({ applied: result.changed, currency: result.currency, reason: result.reason });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error' });
    }
    console.error('Timezone currency signal error:', error);
    res.status(500).json({ error: 'Failed to record timezone' });
  }
});


router.post('/register', async (req, res) => {
  try {
    const { email, password, name, timezone } = registerSchema.parse(req.body);

    // Self-hosted: the first account, then invited people only (lib/instance.ts).
    const signup = await signupDecision(email);
    if (!signup.allowed) return res.status(403).json({ error: signup.reason, code: 'SIGNUP_CLOSED' });
    const verify = requiresEmailVerification();

    // Layer 1 - MX record check (silent, allow through on timeout). Not on a
    // self-hosted install, whose people may well use an internal mail domain.
    if (!isSelfHosted()) {
      const mxValid = await domainHasMx(email);
      if (!mxValid) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
    }

    // Check if user exists
    const existingUser = await prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      return res.status(400).json({ error: 'User already exists' });
    }


    const hashedPassword = await bcrypt.hash(password, 10);
    const strength = zxcvbn(password).score;


    const user = await (prisma.user as any).create({
      data: {
        email,
        password: hashedPassword,
        name,
        passwordStrength: strength,
        passwordChangedAt: new Date(), // Set on registration too
        // Nothing to verify with on a self-hosted install that has no mail.
        ...(verify ? {} : { emailVerified: true }),
      },
      select: {
        id: true,
        email: true,
        name: true,
        avatar: true,
        isAdmin: true,
        createdAt: true,
        passwordChangedAt: true,
        passwordStrength: true,
        githubId: true,
        githubUsername: true,
        githubAccessToken: true,
        githubAvatar: true,
        currency: true,
        plan: true,
        subscriptionStatus: true,
        subscriptionEndsAt: true,
        sshKeys: { select: { id: true } },
      },
    });

    // Timezone first, IP as the fallback, and the difference is not academic:
    // the two signups that exposed this were both on Starlink, whose whole
    // IPv4 range is registered to a US entity, so IP quoted two Nigerian
    // developers in dollars while their clocks read Africa/Lagos the entire
    // time. Recorded with its source so a later payment can overrule whichever
    // of the two we used here.
    const fromZone = currencyFromTimezone(timezone);
    const detected = fromZone ?? ((await detectCurrency(req.ip)) as Currency);
    const source = fromZone ? 'timezone' : 'ip';
    console.log(
      `[Currency] ${user.email}: ${detected} from ${source}` +
        (fromZone ? ` (${timezone})` : ` (ip ${req.ip})`)
    );
    await applyCurrencySignal(user.id, detected, source);
    (user as any).currency = detected;
    (user as any).currencySource = source;

    // The first account on a self-hosted install is its admin. Decided by who
    // is oldest, not by the count read before creating, so two people signing
    // up at the same moment cannot both become admin.
    let becameFirstAdmin = false;
    if (signup.firstAccount) {
      const oldest = await prisma.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } });
      if (oldest?.id === user.id) {
        await prisma.user.update({ where: { id: user.id }, data: { isAdmin: true } });
        user.isAdmin = true;
        becameFirstAdmin = true;
      }
    }


    const token = generateToken({ userId: user.id, email: user.email, isAdmin: user.isAdmin });

    // Create session record
    await (prisma as any).session.create({
      data: {
        userId: user.id,
        token,
        ua: req.headers['user-agent'],
        ip: req.ip,
      },
    });

    audit({ userId: user.id, action: 'register', status: 'success', message: `New account registered`, ipAddress: req.ip });

    res.status(201).json({
      message: 'User created successfully',
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        createdAt: user.createdAt,
        currency: (user as any).currency || 'USD',
        plan: user.plan || 'FREE',
        subscriptionStatus: user.subscriptionStatus,
        subscriptionEndsAt: user.subscriptionEndsAt,
        // GET /auth/me returned this and login did not, which is why the
        // grace-period banner would not go away. It hides itself once a user has
        // actually been downgraded, and without lockedAt it could never tell that
        // had happened - while every other field it needs to conclude "expired"
        // was already here. So it warned about an expiry that was resolved weeks
        // ago, to someone already on the Free plan.
        lockedAt: (user as any).lockedAt ?? null,
        securityScore: computeSecurityScore(user as any),
        emailVerified: !verify,
        isAdmin: user.isAdmin,
      },
      token,
    });

    // A new install's own server connects itself, so the dashboard opens with it already
    // coming online. Not awaited: it takes a minute. If it fails, the Servers page still
    // offers "Connect this server".
    if (becameFirstAdmin) {
      void import('./instance-host.routes')
        .then((m) => m.connectInstallHost(user.id, req.ip))
        .catch((e) => console.error('[InstanceHost] auto-connect:', e?.message || e));
    }

    // Layer 2 - Send verification email (non-blocking)
    if (verify) (async () => {
      try {
        const verifyToken = crypto.randomBytes(32).toString('hex');
        await prisma.verification.create({
          data: {
            userId: user.id,
            type: 'email_verification',
            targetId: verifyToken,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
        const verifyUrl = `${process.env.FRONTEND_URL}/verify?token=${verifyToken}`;
        await sendEmail({
          to: user.email,
          subject: 'Verify your Symplax email',
          html: getEmailVerificationTemplate(user.name, verifyUrl),
        });
      } catch (err) {
        console.error('[Verify Email] Failed to send verification email:', err);
      }
    })();
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Register error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});


// ── GET /verify-email?token= - consume verification token ────────────────────
router.get('/verify-email', async (req, res) => {
  try {
    const { token } = req.query;
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ error: 'Invalid token.' });
    }

    const record = await prisma.verification.findFirst({
      where: { targetId: token, type: 'email_verification' },
    });

    if (!record) {
      return res.status(404).json({ error: 'not_found' });
    }

    if (record.expiresAt < new Date()) {
      await prisma.verification.delete({ where: { id: record.id } });
      return res.status(410).json({ error: 'expired' });
    }

    const [verifiedUser] = await Promise.all([
      (prisma.user as any).update({ where: { id: record.userId }, data: { emailVerified: true } }),
      prisma.verification.delete({ where: { id: record.id } }),
    ]);

    invalidateSessionCacheForUser(record.userId);

    // Password signups never get a welcome email at registration (they can't
    // do anything until verified anyway) - send it now instead, on the same
    // trigger GitHub signups get it at (becoming a real, usable account).
    sendEmail({
      to: verifiedUser.email,
      subject: '⚡️ Welcome to Symplax!',
      html: getWelcomeTemplate(verifiedUser.name),
    }).catch((err) => console.error('[Welcome Email] Failed:', err));

    return res.json({ success: true });
  } catch (err) {
    console.error('[verify-email]', err);
    res.status(500).json({ error: 'Verification failed.' });
  }
});

// ── POST /resend-verification - resend with 60s cooldown ──────────────────────
router.post('/resend-verification', authenticate, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const user = await (prisma.user as any).findUnique({
      where: { id: userId },
      select: { email: true, name: true, emailVerified: true },
    });
    if (!user) return res.status(404).json({ error: 'User not found.' });
    if (user.emailVerified) return res.status(400).json({ error: 'Email already verified.' });

    // Enforce 60s cooldown
    const recent = await prisma.verification.findFirst({
      where: {
        userId,
        type: 'email_verification',
        createdAt: { gte: new Date(Date.now() - 60_000) },
      },
    });
    if (recent) {
      const secondsLeft = Math.ceil((recent.createdAt.getTime() + 60_000 - Date.now()) / 1000);
      return res.status(429).json({ error: `Please wait ${secondsLeft}s before requesting another email.` });
    }

    // Delete old tokens, create a fresh one
    await prisma.verification.deleteMany({ where: { userId, type: 'email_verification' } });
    const verifyToken = crypto.randomBytes(32).toString('hex');
    await prisma.verification.create({
      data: {
        userId,
        type: 'email_verification',
        targetId: verifyToken,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    const verifyUrl = `${process.env.FRONTEND_URL}/verify?token=${verifyToken}`;
    await sendEmail({
      to: user.email,
      subject: 'Verify your Symplax email',
      html: getEmailVerificationTemplate(user.name, verifyUrl),
    });

    return res.json({ success: true });
  } catch (err) {
    console.error('[resend-verification]', err);
    res.status(500).json({ error: 'Failed to resend verification email.' });
  }
});

router.post('/logout', authenticate, async (req: AuthRequest, res) => {
  try {
    if (req.token) {
      await (prisma as any).session.deleteMany({
        where: { token: req.token },
      });
    }
    audit({ userId: req.user!.userId, action: 'logout', status: 'success', message: 'Session ended', ipAddress: req.ip });
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Logout failed' });
  }
});

// List active sessions
router.get('/sessions', authenticate, async (req: AuthRequest, res) => {
  try {
    const sessions = await (prisma as any).session.findMany({
      where: { userId: req.user!.userId },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true, ua: true, ip: true, lastSeenAt: true, createdAt: true, token: true },
    });

    res.json(
      sessions.map((s: any) => ({
        id: s.id,
        ua: s.ua,
        ip: s.ip,
        lastSeenAt: s.lastSeenAt,
        createdAt: s.createdAt,
        isCurrent: s.token === req.token,
      }))
    );
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
});

// Revoke specific session
router.delete('/sessions/:id', authenticate, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;

    // Ensure session belongs to user
    const session = await (prisma as any).session.findFirst({
      where: { id, userId: req.user!.userId },
    });

    if (!session) {
      return res.status(404).json({ error: 'Session not found' });
    }

    await (prisma as any).session.delete({ where: { id } });
    res.json({ message: 'Session revoked' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke session' });
  }
});


router.post('/login', async (req, res) => {
  try {
    const { email, password } = loginSchema.parse(req.body);


    const user = await (prisma.user as any).findUnique({
      where: { email },
      include: { sshKeys: { select: { id: true } } },
    });

    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (user.subscriptionStatus === 'suspended') {
      return res.status(403).json({ error: 'Your account has been suspended. Please contact support.' });
    }

    const isValidPassword = await bcrypt.compare(password, user.password);

    if (!isValidPassword) {
      audit({ userId: user.id, action: 'login_failed', status: 'error', message: 'Invalid password attempt', ipAddress: req.ip });
      return res.status(401).json({ error: 'Invalid credentials' });
    }


    const token = generateToken({ userId: user.id, email: user.email, isAdmin: user.isAdmin });

    // Create session record
    await (prisma as any).session.create({
      data: {
        userId: user.id,
        token,
        ua: req.headers['user-agent'],
        ip: req.ip,
      },
    });

    // Currency is detected once at signup only (see /register) - re-detecting
    // on every login multiplied our ipapi.co call volume for no benefit and
    // was the reason we kept hitting its rate limit in production.
    const userCurrency = user.currency || 'USD';

    audit({ userId: user.id, action: 'login', status: 'success', message: 'Successful login', ipAddress: req.ip });

    // login() in AuthContext sets user state directly from this response
    // rather than following up with /auth/me, so an existing user with
    // Pro/Team access from a managed VPS purchase needs it here too - else
    // the sidebar badge would show nothing until the next full refetch.
    const effectivePlan = await getEffectivePlan(user.id);

    res.json({
      message: 'Login successful',
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        createdAt: user.createdAt,
        currency: userCurrency,
        plan: user.plan || 'FREE',
        effectivePlan,
        subscriptionStatus: user.subscriptionStatus,
        subscriptionEndsAt: user.subscriptionEndsAt,
        // GET /auth/me returned this and login did not, which is why the
        // grace-period banner would not go away. It hides itself once a user has
        // actually been downgraded, and without lockedAt it could never tell that
        // had happened - while every other field it needs to conclude "expired"
        // was already here. So it warned about an expiry that was resolved weeks
        // ago, to someone already on the Free plan.
        lockedAt: (user as any).lockedAt ?? null,
        securityScore: computeSecurityScore(user as any),
        githubConnected: !!(user as any).githubAccessToken,
        githubHasInstallation: !!(user as any).githubInstallationId,
        githubUsername: (user as any).githubUsername,
        isAdmin: user.isAdmin ?? false,
        mustChangePassword: user.mustChangePassword ?? false,
        emailVerified: (user as any).emailVerified ?? true,
      },
      token,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

// Get current user
router.get('/me', authenticate, async (req: AuthRequest, res) => {
  try {
    const user = await (prisma.user as any).findUnique({
      where: { id: req.user!.userId },
      select: {
        id: true,
        email: true,
        name: true,
        avatar: true,
        createdAt: true,
        passwordChangedAt: true,
        passwordStrength: true,
        githubId: true,
        githubUsername: true,
        githubAvatar: true,
        githubAccessToken: true,
        currency: true,
        isAdmin: true,
        plan: true,
        subscriptionStatus: true,
        subscriptionEndsAt: true,
        notificationPrefs: true,
        mustChangePassword: true,
        emailVerified: true,
        graceEmail1SentAt: true,
        graceEmail3SentAt: true,
        lockedAt: true,
        hasVps: true,
        hasSeenOnboarding: true,
        walletBalance: true,
        walletCurrency: true,
        sshKeys: { select: { id: true } },
        servers: { select: { id: true }, take: 1 },
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Compute security score using 4 factors (Max 6 points)
    let scoreValue = 0;

    // 1. Password Age (+2)
    if (user.passwordChangedAt) {
      const daysSinceChange =
        (Date.now() - user.passwordChangedAt.getTime()) / (24 * 60 * 60 * 1000);
      if (daysSinceChange <= 90) scoreValue += 2;
      else scoreValue += 1;
    } else {
      const accountAgeDays = (Date.now() - user.createdAt.getTime()) / (24 * 60 * 60 * 1000);
      if (accountAgeDays < 30) scoreValue += 2;
    }

    // 2. Password Strength (+2)
    if (user.passwordStrength >= 3) scoreValue += 2;
    else if (user.passwordStrength >= 2) scoreValue += 1;

    // 3. Avatar (+1)
    if (user.avatar) scoreValue += 1;

    // 4. SSH Keys (+1)
    if ((user as any).sshKeys && (user as any).sshKeys.length > 0) scoreValue += 1;

    // Display-only - plan below stays the raw direct/BYO value on purpose
    // (VpsOnboardingModal needs that exact distinction to know whether a
    // management fee is already covered). Anything just *showing* the
    // user's plan (sidebar badge, etc.) should use this instead, since a
    // managed-VPS purchase can grant Pro/Team without ever touching `plan`.
    const effectivePlan = await getEffectivePlan(user.id);

    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        createdAt: user.createdAt,
        currency: user.currency,
        plan: user.plan || 'FREE',
        effectivePlan,
        subscriptionStatus: user.subscriptionStatus,
        subscriptionEndsAt: user.subscriptionEndsAt,
        walletBalance: Number(user.walletBalance),
        walletCurrency: user.walletCurrency,
        notificationPrefs: (user as any).notificationPrefs || null,
        securityScore: computeSecurityScore(user as any),
        githubConnected: !!(user as any).githubAccessToken,
        githubHasInstallation: !!(user as any).githubInstallationId,
        githubUsername: (user as any).githubUsername,
        isAdmin: (user as any).isAdmin ?? false,
        mustChangePassword: (user as any).mustChangePassword ?? false,
        emailVerified: (user as any).emailVerified ?? true,
        graceEmail1SentAt: (user as any).graceEmail1SentAt ?? null,
        graceEmail3SentAt: (user as any).graceEmail3SentAt ?? null,
        lockedAt: (user as any).lockedAt ?? null,
        hasVps: (user as any).hasVps ?? null,
        // Never show the one-time VPS question to a user who already has a
        // server connected - covers accounts created before this shipped.
        shouldShowOnboarding:
          !(user as any).hasSeenOnboarding && (user as any).servers.length === 0,
      },
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Failed to fetch user' });
  }
});

// Update profile (name and/or notificationPrefs)
router.patch('/me', authenticate, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      name: z.string().min(2).optional(),
      notificationPrefs: z
        .object({
          server: z.boolean(),
          deployments: z.boolean(),
          billing: z.boolean(),
          marketing: z.boolean(),
        })
        .optional(),
    });
    const body = schema.parse(req.body);

    if (!body.name && !body.notificationPrefs) {
      return res.status(400).json({ error: 'Nothing to update' });
    }

    const user = await (prisma.user as any).update({
      where: { id: req.user!.userId },
      data: {
        ...(body.name && { name: body.name }),
        ...(body.notificationPrefs && { notificationPrefs: body.notificationPrefs }),
      },
      select: { id: true, email: true, name: true, avatar: true, notificationPrefs: true },
    });

    res.json({ message: 'Profile updated', user });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Update profile error:', error);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// One-time post-verification question: does this user already have a VPS?
// Answering (either button) permanently dismisses the onboarding modal.
router.post('/me/onboarding', authenticate, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({ hasVps: z.boolean() });
    const { hasVps } = schema.parse(req.body);

    await (prisma.user as any).update({
      where: { id: req.user!.userId },
      data: { hasVps, hasSeenOnboarding: true },
    });

    res.json({ message: 'Onboarding answer saved' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Save onboarding answer error:', error);
    res.status(500).json({ error: 'Failed to save onboarding answer' });
  }
});


router.post('/change-password', authenticate, async (req: AuthRequest, res) => {
  try {
    const { currentPassword, newPassword } = z
      .object({
        currentPassword: z.string().min(1),
        newPassword: z.string().min(8),
      })
      .parse(req.body);

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const isValid = await bcrypt.compare(currentPassword, user.password);
    if (!isValid) return res.status(400).json({ error: 'Current password is incorrect' });

    const hashed = await bcrypt.hash(newPassword, 10);
    const strength = zxcvbn(newPassword).score;
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashed,
        passwordChangedAt: new Date(),
        passwordStrength: strength,
        mustChangePassword: false,
      },
    });

    audit({ userId: req.user!.userId, action: 'account_password_changed', status: 'success', message: 'Account password changed', ipAddress: req.ip });

    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Failed to change password' });
  }
});


router.post('/avatar', authenticate, upload.single('avatar'), async (req: AuthRequest, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const avatarUrl = await uploadToCloudinary(req.file.buffer, {
      public_id: `user_${req.user!.userId}`,
    });

    const user = await prisma.user.update({
      where: { id: req.user!.userId },
      data: { avatar: avatarUrl },
      select: { id: true, email: true, name: true, avatar: true },
    });

    res.json({ message: 'Avatar updated', user });
  } catch (error) {
    console.error('Avatar upload error:', error);
    res.status(500).json({ error: 'Failed to upload avatar' });
  }
});


router.delete('/me', authenticate, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;

    // Team.owner is onDelete: Cascade - deleting an owner with teammates still
    // in the team would silently destroy the team and kick everyone out with
    // no warning. Block until they transfer ownership or remove the others.
    const ownedTeamsWithOthers = await (prisma.team as any).findMany({
      where: { ownerId: userId, members: { some: { userId: { not: userId } } } },
      select: { name: true },
    });
    if (ownedTeamsWithOthers.length > 0) {
      return res.status(409).json({
        error: `You own ${ownedTeamsWithOthers.length === 1 ? `the team "${ownedTeamsWithOthers[0].name}"` : `${ownedTeamsWithOthers.length} teams`} with other members. Remove all other members (or transfer ownership) before deleting your account.`,
      });
    }

    // Stop the payment provider charging a card with no account behind it:
    // deleting the row here tells it nothing.
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { subscriptionId: true } });
    if (user?.subscriptionId) {
      try {
        await cloud.cancelPlanSubscription(user.subscriptionId);
      } catch (flwError) {
        console.error('[Account Delete] Failed to cancel the subscription:', flwError);
        return res.status(502).json({
          error: 'Could not cancel your active subscription with our payment provider. Please contact support before deleting your account.',
        });
      }
    }

    await prisma.user.delete({ where: { id: userId } });
    audit({ userId, action: 'account_deleted', status: 'warning', message: 'Account permanently deleted', ipAddress: req.ip });
    res.json({ message: 'Account deleted successfully' });
  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({ error: 'Failed to delete account' });
  }
});

// Forgot Password -> Send OTP
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = z.object({ email: z.string().email() }).parse(req.body);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(404).json({ error: 'No account found with this email address.' });
    }

    // Rate Limiting Check: last OTP for this user must be > 60s ago
    const lastReset = await (prisma as any).passwordReset.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    });

    if (lastReset && Date.now() - lastReset.createdAt.getTime() < 60000) {
      const waitTime = Math.ceil((60000 - (Date.now() - lastReset.createdAt.getTime())) / 1000);
      return res.status(429).json({ 
        error: 'TOO_MANY_REQUESTS', 
        message: `Please wait ${waitTime} seconds before requesting a new code.`,
        details: { retryAfter: waitTime }
      });
    }


    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const digits = '0123456789';
    let otp = '';
    for (let i = 0; i < 2; i++) otp += letters.charAt(Math.floor(Math.random() * letters.length));
    for (let i = 0; i < 4; i++) otp += digits.charAt(Math.floor(Math.random() * digits.length));
    
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 mins

    // Save to DB
    await (prisma as any).passwordReset.create({
      data: {
        userId: user.id,
        otp,
        expiresAt,
      },
    });


    await sendEmail({
      to: user.email,
      subject: 'Password Reset OTP - Symplax',
      html: getOTPTemplate(otp, user.name),
    });

    res.json({ message: 'OTP sent successfully' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Failed to process request' });
  }
});

// Reset Password -> Verify OTP
router.post('/reset-password', async (req, res) => {
  try {
    const { email, otp, newPassword } = z.object({
      email: z.string().email(),
      otp: z.string().length(6),
      newPassword: z.string().min(8),
    }).parse(req.body);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Find valid OTP
    const resetRecord = await (prisma as any).passwordReset.findFirst({
      where: {
        userId: user.id,
        otp,
        expiresAt: { gt: new Date() },
      },
    });

    if (!resetRecord) {
      return res.status(400).json({ error: 'Invalid or expired OTP' });
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const strength = zxcvbn(newPassword).score;


    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        passwordStrength: strength,
        passwordChangedAt: new Date(),
      },
    });


    await (prisma as any).passwordReset.delete({ where: { id: resetRecord.id } });

    audit({ userId: user.id, action: 'password_reset', status: 'success', message: 'Password reset via forgot-password flow', ipAddress: req.ip });

    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});
// Verify account password (re-auth)
router.post('/verify-password', authenticate, async (req: AuthRequest, res) => {
  try {
    const { password } = z.object({ password: z.string() }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    
    if (!user) return res.status(404).json({ error: 'User not found' });

    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) return res.status(401).json({ error: 'Invalid password' });

    // Mark as verified for 15 minutes
    await (prisma as any).verification.deleteMany({
      where: { userId: user.id, type: 'password_reauth' }
    });
    
    await (prisma as any).verification.create({
      data: {
        userId: user.id,
        type: 'password_reauth',
        expiresAt: new Date(Date.now() + 15 * 60 * 1000)
      }
    });

    res.json({ success: true, message: 'Identity confirmed' });
  } catch (error) {
    res.status(500).json({ error: 'Verification failed' });
  }
});

// Send generic OTP for sensitive actions
router.post('/send-otp', authenticate, async (req: AuthRequest, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Rate limit: 1 OTP per minute
    const recentOtp = await (prisma as any).otp.findFirst({
      where: { 
        userId: user.id, 
        type: 'account_mfa',
        createdAt: { gt: new Date(Date.now() - 60 * 1000) }
      }
    });

    if (recentOtp) {
      return res.status(429).json({ error: 'Please wait 60 seconds before requesting another code.' });
    }

    // Generate 6-digit code
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    // Save
    await (prisma as any).otp.deleteMany({
      where: { userId: user.id, type: 'account_mfa' }
    });
    
    await (prisma as any).otp.create({
      data: {
        userId: user.id,
        code,
        type: 'account_mfa',
        expiresAt
      }
    });


    await sendEmail({
      to: user.email,
      subject: '[Security] Action required: Verification code',
      html: getOTPTemplate(code, user.name),
    });

    res.json({ success: true, message: 'Security code sent' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to send code' });
  }
});

// Verify OTP for sensitive actions
router.post('/verify-otp', authenticate, async (req: AuthRequest, res) => {
  try {
    const { code } = z.object({ code: z.string().length(6) }).parse(req.body);
    const userId = req.user!.userId;

    const validOtp = await (prisma as any).otp.findFirst({
      where: {
        userId,
        code,
        type: 'account_mfa',
        expiresAt: { gt: new Date() }
      }
    });

    if (!validOtp) {
      return res.status(401).json({ error: 'Invalid or expired code' });
    }


    await (prisma as any).otp.delete({ where: { id: validOtp.id } });


    await (prisma as any).verification.deleteMany({
      where: { userId, type: 'otp_verify' }
    });
    
    await (prisma as any).verification.create({
      data: {
        userId,
        type: 'otp_verify',
        expiresAt: new Date(Date.now() + 15 * 60 * 1000)
      }
    });

    res.json({ success: true, message: 'OTP verified' });
  } catch (error) {
    res.status(500).json({ error: 'Verification failed' });
  }
});


export default router;
