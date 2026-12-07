import { Router } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { sendEmail, emailLayout } from '../lib/email';
import { feedbackAvailable, feedbackRecipient } from '../lib/instance';

const router = Router();

router.post('/', authenticate, async (req: AuthRequest, res) => {
  try {
    const { message, page } = req.body;
    const user = req.user;

    if (!message?.trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }

    // Whoever reads feedback is set per deployment. A self-hosted install sets neither, and what its people
    // write (with their email and what they were looking at) must never travel to Symplax's inbox.
    // Without a reader and mail to reach them, it is not set up: the dashboard hides the button, and
    // anything that still posts here is told so, not left to think it was sent.
    const founderEmail = feedbackRecipient();
    if (!founderEmail || !feedbackAvailable()) {
      return res.status(503).json({ error: 'Feedback is not set up on this install.' });
    }
    const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]!);
    const submittedAt = new Date().toUTCString();

    await sendEmail({
      to: founderEmail,
      subject: `[Symplax Feedback] from ${user?.email || 'unknown'}`,
      html: emailLayout(`
        <h1 class="title" style="margin:0 0 24px;font-size:24px;line-height:32px;">New feedback</h1>
        <p class="text" style="white-space:pre-wrap;">${escape(message.trim())}</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;margin:24px 0 0;border-collapse:collapse;border-top:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0;font-size:13px;line-height:20px;">
          <tr style="border-top:1px solid #e2e8f0;"><td style="padding:12px 0;color:#64748b;width:25%;">User</td><td style="padding:12px 0;font-weight:600;color:#1e293b;overflow-wrap:anywhere;">${escape(user?.email || 'unknown')}</td></tr>
          <tr style="border-top:1px solid #e2e8f0;"><td style="padding:12px 0;color:#64748b;">Page</td><td style="padding:12px 0;font-weight:600;color:#1e293b;overflow-wrap:anywhere;">${escape(page || '/')}</td></tr>
          <tr style="border-top:1px solid #e2e8f0;"><td style="padding:12px 0;color:#64748b;">Time</td><td style="padding:12px 0;font-weight:600;color:#1e293b;">${escape(submittedAt)}</td></tr>
        </table>
      `, 'This is internal feedback from a Symplax user.'),
    });

    res.json({ success: true });
  } catch (error: any) {
    console.error('[Feedback] Error:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
