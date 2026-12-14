import { emailLayout } from '../lib/email';
import { dashboardLink } from '../lib/site-url';

// Operational notifications use neutral metadata rows and a full-width brand CTA.
// Reserve code boxes for verification codes rather than alert metrics.
function alertMetadata(rows: [string, string][]) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width: 100%; border-collapse: collapse; margin: 24px 0; font-size: 14px; line-height: 22px; border-bottom: 1px solid #e2e8f0;">
    ${rows.map(([label, value]) => `<tr style="border-top: 1px solid #e2e8f0;">
      <td style="padding: 14px 0; color: #64748b; width: 45%;">${escape(label)}</td>
      <td class="text" style="padding: 14px 0; font-weight: 600; overflow-wrap: anywhere;">${escape(value)}</td>
    </tr>`).join('')}
  </table>`;
}


export function getEmailVerificationTemplate(name: string, verifyUrl: string) {
  return emailLayout(`
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${name},</p>
    <p class="text">
      Thanks for signing up for Symplax! Please verify your email address to activate your account.
    </p>

    <div style="margin: 32px 0;">
      <a href="${verifyUrl}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">
        Verify my email
      </a>
    </div>

    <p class="text" style="font-size: 13px;">This link expires in 24 hours. If you didn't create an account, you can ignore this email.</p>
  `, `For security, never share this link with anyone.`);
}

export function getServerOfflineTemplate(
  name: string,
  serverName: string,
  serverIp: string,
  dashboardUrl: string,
) {
  return emailLayout(`
    <h1 class="title">Server unreachable</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      We were unable to reach one of your servers. It has been marked as offline and is currently not responding to health checks.
    </p>

    ${alertMetadata([['Server', serverName], ['IP address', serverIp], ['Status', 'Offline']])}


    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardUrl}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View Server</a>
    </div>
  `, `You are receiving this alert because server monitoring is enabled on your account. Manage your notification preferences in account settings.`);
}

export function getServerOnlineTemplate(
  name: string,
  serverName: string,
  serverIp: string,
  dashboardUrl: string,
) {
  return emailLayout(`
    <h1 class="title">Server back online</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Your server is back online and responding to health checks.
    </p>

    ${alertMetadata([['Server', serverName], ['IP address', serverIp], ['Status', 'Online']])}


    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardUrl}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View Server</a>
    </div>
  `, `You are receiving this alert because server monitoring is enabled on your account. Manage your notification preferences in account settings.`);
}

// Failure details belong in the dashboard, not in notification emails.
function deploymentFailureEmail(
  name: string,
  appName: string,
  dashboardUrl: string,
  commitMessage: string | null = null,
) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);

  return emailLayout(`
    <h1 class="title">Deployment failed</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      The deployment for <strong>${escape(appName)}</strong> could not be completed.
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0; border: 1px solid #e2e8f0; border-radius: 8px;">
      <tr>
        <td style="padding: 16px 20px;">
          <span style="font-size: 13px; font-weight: 700; color: #dc2626;">Deployment unsuccessful</span>
          <p class="text" style="margin: 8px 0 0;">Open the deployment logs to review the details.</p>
        </td>
      </tr>
    </table>

    ${commitMessage ? `<p class="text" style="font-size: 13px; overflow-wrap: anywhere; word-break: break-word;"><strong>Commit:</strong> ${escape(commitMessage)}</p>` : ''}

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="background-color: #10b981; color: #ffffff; border-radius: 8px; text-decoration: none; font-weight: 600; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View deployment logs</a>
    </div>
  `, `You are receiving this because deployment notifications are enabled on your account.`);
}

export function getDeploymentFailedTemplate(
  name: string,
  appName: string,
  _reason: string,
  dashboardUrl: string,
) {
  return deploymentFailureEmail(name, appName, dashboardUrl);
}

export function getAccountSuspendedTemplate(name: string, supportUrl: string) {
  return emailLayout(`
    <h1 class="title">Account suspended</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Your Symplax account has been suspended by an administrator. While suspended, you will not be able to access your dashboard, servers, or any associated services.
    </p>

    ${alertMetadata([['Account status', 'Suspended']])}

    <p class="text" style="font-size: 13px;">If you believe this was a mistake, contact support to request a review.</p>

    <div style="margin: 28px 0; text-align: center;">
      <a href="${supportUrl}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Contact Support</a>
    </div>
  `, `You are receiving this notification because an administrative action was taken on your account.`);
}

export function getAccountUnsuspendedTemplate(name: string, dashboardUrl: string) {
  return emailLayout(`
    <h1 class="title">Account restored</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Good news. Your Symplax account has been reinstated by an administrator. You now have full access to your dashboard, servers, and all associated services.
    </p>

    ${alertMetadata([['Account status', 'Active']])}


    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardUrl}" class="button" style="padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Go to Dashboard</a>
    </div>
  `, `You are receiving this notification because an administrative action was taken on your account.`);
}

export function getDockerCleanupTemplate(
  name: string,
  serverName: string,
  reclaimableGB: string,
  dashboardUrl: string,
) {
  return emailLayout(`
    <h1 class="title">Docker storage alert</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Your server <strong>${serverName}</strong> has more than 3 GB of reclaimable Docker space. Running a cleanup will free this up without affecting any of your running apps.
    </p>

    ${alertMetadata([['Server', serverName], ['Reclaimable space', reclaimableGB]])}


    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardUrl}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Run Cleanup</a>
    </div>
  `, `You are receiving this alert because your server has accumulated reclaimable Docker space. Sent at most once per day per server.`);
}

export function getBillingReceiptTemplate(
  name: string,
  planName: string,
  amount: number,
  currency: string,
  txRef: string,
  renewalDate: string,
  dashboardUrl: string,
) {
  const formattedAmount = currency === 'NGN'
    ? `NGN ${amount.toLocaleString()}`
    : `$${amount.toFixed(2)} USD`;
  const amountNumeric = amount.toFixed(2);
  const priceCurrency = currency === 'NGN' ? 'NGN' : 'USD';
  const orderDate = new Date().toISOString();
  const paidDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  // Gmail reads this JSON-LD to tag the email as a receipt and surface it
  // in the Purchases tab. Placed in the body - Gmail detects it in both head and body.
  const schemaMarkup = `
    <script type="application/ld+json">
    {
      "@context": "http://schema.org",
      "@type": "Order",
      "merchant": { "@type": "Organization", "name": "Symplax", "url": "https://symplax.com" },
      "orderNumber": "${txRef}",
      "orderDate": "${orderDate}",
      "orderStatus": "http://schema.org/OrderDelivered",
      "priceCurrency": "${priceCurrency}",
      "price": "${amountNumeric}",
      "url": "${dashboardUrl}",
      "acceptedOffer": {
        "@type": "Offer",
        "itemOffered": { "@type": "Product", "name": "Symplax ${planName} Plan" },
        "price": "${amountNumeric}",
        "priceCurrency": "${priceCurrency}"
      },
      "customer": { "@type": "Person", "name": "${name}" }
    }
    </script>`;

  return emailLayout(`
    ${schemaMarkup}

    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Payment received</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Your payment was received and your <strong>${planName} Plan</strong> is now active. Thank you for choosing Symplax.
    </p>

    <table style="width: 100%; border-collapse: collapse; margin: 24px 0; font-size: 13px;">
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Plan</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">Symplax ${planName}</td>
      </tr>
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Billing period</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">Monthly</td>
      </tr>
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Date paid</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">${paidDate}</td>
      </tr>
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Next renewal</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">${renewalDate}</td>
      </tr>
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Amount</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">${formattedAmount}</td>
      </tr>
      <tr>
        <td style="padding: 10px 0; color: #64748b;">Reference</td>
        <td style="padding: 10px 0; text-align: right; font-family: monospace; font-size: 11px; color: #94a3b8;">${txRef}</td>
      </tr>
    </table>

    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardUrl}" class="button" style="padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View Billing Dashboard</a>
    </div>
  `, `Keep this email as your payment receipt. Questions? Contact us at support@symplax.com.`);
}

// Wallet top-ups are a one-time credit, not a recurring plan - reusing
// getBillingReceiptTemplate's "Plan is now active / Next renewal" copy would
// read as nonsense here, so this is its own template rather than a
// parameterized branch of that one.
export function getWalletTopupReceiptTemplate(
  name: string,
  amount: number,
  currency: 'NGN' | 'USD',
  newBalance: number,
  txRef: string,
  dashboardUrl: string,
) {
  const formatAmount = (n: number) => currency === 'NGN' ? `NGN ${n.toLocaleString()}` : `$${n.toFixed(2)} USD`;
  const formattedAmount = formatAmount(amount);
  const formattedBalance = formatAmount(newBalance);
  const amountNumeric = amount.toFixed(2);
  const priceCurrency = currency === 'NGN' ? 'NGN' : 'USD';
  const orderDate = new Date().toISOString();
  const paidDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  // Same Gmail receipt-tagging trick as getBillingReceiptTemplate.
  const schemaMarkup = `
    <script type="application/ld+json">
    {
      "@context": "http://schema.org",
      "@type": "Order",
      "merchant": { "@type": "Organization", "name": "Symplax", "url": "https://symplax.com" },
      "orderNumber": "${txRef}",
      "orderDate": "${orderDate}",
      "orderStatus": "http://schema.org/OrderDelivered",
      "priceCurrency": "${priceCurrency}",
      "price": "${amountNumeric}",
      "url": "${dashboardUrl}",
      "acceptedOffer": {
        "@type": "Offer",
        "itemOffered": { "@type": "Product", "name": "Symplax Wallet Top-up" },
        "price": "${amountNumeric}",
        "priceCurrency": "${priceCurrency}"
      },
      "customer": { "@type": "Person", "name": "${name}" }
    }
    </script>`;

  return emailLayout(`
    ${schemaMarkup}

    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Payment received</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Your wallet top-up was received. Thank you for topping up your Symplax wallet.
    </p>

    <table style="width: 100%; border-collapse: collapse; margin: 24px 0; font-size: 13px;">
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Description</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">Wallet top-up</td>
      </tr>
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Date paid</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">${paidDate}</td>
      </tr>
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">Amount</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">${formattedAmount}</td>
      </tr>
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px 0; color: #64748b;">New wallet balance</td>
        <td style="padding: 10px 0; text-align: right; font-weight: 600; color: #1e293b;">${formattedBalance}</td>
      </tr>
      <tr>
        <td style="padding: 10px 0; color: #64748b;">Reference</td>
        <td style="padding: 10px 0; text-align: right; font-family: monospace; font-size: 11px; color: #94a3b8;">${txRef}</td>
      </tr>
    </table>

    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardUrl}" class="button" style="padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View Wallet</a>
    </div>
  `, `Keep this email as your payment receipt. Questions? Contact us at support@symplax.com.`);
}

export function getOTPTemplate(otp: string, name: string) {
  const formattedOtp = otp.length === 6 ? `${otp.slice(0, 2)}-${otp.slice(2)}` : otp;
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);

  return emailLayout(
    `
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Reset your password</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Use this code to reset your Symplax password.
    </p>
    
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width: 100%; margin: 24px 0; border-collapse: collapse; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;">
      <tr>
        <td style="padding: 20px 0; text-align: left;">
          <p class="text" style="margin: 0 0 8px; font-size: 13px;">Verification code</p>
          <p class="title" style="margin: 0 0 12px; font-family: monospace; font-size: 32px; line-height: 40px; font-weight: 700; letter-spacing: 6px;">${escape(formattedOtp)}</p>
          <p class="text" style="margin: 0; font-size: 13px;">Expires in 10 minutes</p>
        </td>
      </tr>
    </table>

    <p class="text" style="font-size: 13px;">If you didn't request a password reset, you can ignore this email.</p>
  `,
    `
    For security reasons, never share this code with anyone. Our support team will never ask for your password or OTP over the phone or email.
  `
  );
}

export function getSecurityOTPTemplate(otp: string, name: string, serverName: string) {
  const formattedOtp = otp.length === 6 ? `${otp.slice(0, 3)}-${otp.slice(3)}` : otp;
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);

  return emailLayout(
    `
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Confirm password change</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${escape(name)},</p>
    <p class="text">
      Use this code to change the root password for <strong>${escape(serverName)}</strong>.
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width: 100%; margin: 24px 0; border-collapse: collapse; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;">
      <tr>
        <td style="padding: 20px 0; text-align: left;">
          <p class="text" style="margin: 0 0 8px; font-size: 13px;">Verification code</p>
          <p class="title" style="margin: 0 0 12px; font-family: monospace; font-size: 32px; line-height: 40px; font-weight: 700; letter-spacing: 6px;">${escape(formattedOtp)}</p>
          <p class="text" style="margin: 0; font-size: 13px;">Expires in 10 minutes</p>
        </td>
      </tr>
    </table>

    <p class="text" style="font-size: 13px;">If you did not request this change, contact support immediately.</p>
  `,
    `
    This is a security-sensitive action. Never share this code with anyone.
  `
  );
}

export function getWelcomeTemplate(name: string) {
  const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';

  return emailLayout(`
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text" style="font-size: 18px; font-weight: 700; color: #0f172a; margin-top: 24px;">
      Welcome to simpler server management.
    </p>
    <p class="text">
      We're thrilled to have you onboard. Symplax is built for developers who demand premium control and unparalleled ease when managing their infrastructure.
    </p>

    <div class="steps-container">
      <div class="steps-title">First Steps</div>
      
      <div class="step-row">
        <div class="step-icon-cell">
          <div class="step-icon-inner">
            <div class="step-icon-center">
              <img src="https://res.cloudinary.com/dioiyb833/image/upload/v1784747987/symplax/email-icons/server.png" width="18" height="18" alt="" style="display: inline-block; vertical-align: middle;" />
            </div>
          </div>
        </div>
        <div class="step-text-cell">1. Connect or Buy a Server</div>
      </div>

      <div class="step-row">
        <div class="step-icon-cell">
          <div class="step-icon-inner">
            <div class="step-icon-center">
              <img src="https://res.cloudinary.com/dioiyb833/image/upload/v1784747988/symplax/email-icons/rocket.png" width="18" height="18" alt="" style="display: inline-block; vertical-align: middle;" />
            </div>
          </div>
        </div>
        <div class="step-text-cell">2. Deploy an App</div>
      </div>

      <div class="step-row">
        <div class="step-icon-cell">
          <div class="step-icon-inner">
            <div class="step-icon-center">
              <img src="https://res.cloudinary.com/dioiyb833/image/upload/v1784892987/symplax/email-icons/cloud-v2.png" width="18" height="18" alt="" style="display: inline-block; vertical-align: middle;" />
            </div>
          </div>
        </div>
        <div class="step-text-cell">3. Set up Backups</div>
      </div>
    </div>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; margin: 32px 0;">
      <tr>
        <td bgcolor="#10b981" align="center" style="border-radius: 8px; background-color: #10b981;">
          <a href="${FRONTEND_URL}/dashboard" style="display: block; width: 100%; box-sizing: border-box; padding: 14px 32px; font-size: 16px; font-weight: 600; text-decoration: none; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;"><span style="color: #ffffff !important;">Launch Dashboard</span></a>
        </td>
      </tr>
    </table>

    <p class="text" style="font-size: 13px; text-align: center;">
      Need help getting started? <a href="${FRONTEND_URL}/docs" style="color: #059669;">Read the documentation</a>.
    </p>
  `);
}

export function getDeploySuccessTemplate(
  name: string,
  appName: string,
  commitMessage: string | null,
  duration: number | null,
  dashboardUrl: string,
) {
  const durationLabel = duration
    ? duration < 60 ? `${duration}s` : `${Math.floor(duration / 60)}m ${duration % 60}s`
    : null;
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  const details: [string, string][] = [['Status', 'Live']];
  if (commitMessage) details.push(['Commit', commitMessage]);
  if (durationLabel) details.push(['Build time', durationLabel]);

  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Deployment successful</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      <strong>${escape(appName)}</strong> is live.
    </p>

    ${alertMetadata(details)}

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="background-color: #10b981; color: #ffffff; border-radius: 8px; text-decoration: none; font-weight: 600; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View App</a>
    </div>
  `);
}

export function getDeployFailedTemplate(
  name: string,
  appName: string,
  commitMessage: string | null,
  _errorMessage: string | null,
  dashboardUrl: string,
) {
  return deploymentFailureEmail(name, appName, dashboardUrl, commitMessage);
}

export function getTeamInviteTemplate(
  inviterName: string,
  teamName: string,
  role: string,
  acceptUrl: string,
) {
  const roleLabel = role.charAt(0) + role.slice(1).toLowerCase();
  return emailLayout(`
    <p class="text" style="font-weight: 600; color: #1e293b;">You're invited!</p>
    <p class="text">
      <strong>${inviterName}</strong> has invited you to join the <strong>${teamName}</strong> team on Symplax as a <strong>${roleLabel}</strong>.
    </p>


    <div style="margin: 32px 0; text-align: center;">
      <a href="${acceptUrl}" class="button" style="padding: 14px 32px; font-size: 16px; display: block; width: 100%; box-sizing: border-box; text-align: center;">Accept Invitation</a>
    </div>

    <p class="text" style="font-size: 13px;">This invitation expires in 7 days. You can create an account when you accept.</p>
  `);
}

export function getTeamJoinedTemplate(
  ownerName: string,
  memberName: string,
  memberEmail: string,
  teamName: string,
  role: string,
  dashboardUrl: string,
) {
  const roleLabel = role.charAt(0) + role.slice(1).toLowerCase();
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  const member = memberName || memberEmail;

  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">New team member</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(ownerName)},</p>
    <p class="text">
      <strong>${escape(member)}</strong> accepted their invite to <strong>${escape(teamName)}</strong>.
    </p>

    ${alertMetadata([['Member', member], ['Email', memberEmail], ['Role', roleLabel]])}

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View Team</a>
    </div>
  `, `You are receiving this because you own the ${teamName} team on Symplax.`);
}

export function getRoleChangedTemplate(
  memberName: string,
  teamName: string,
  oldRole: string,
  newRole: string,
  dashboardUrl: string,
) {
  const fmt = (r: string) => r.charAt(0) + r.slice(1).toLowerCase();
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);

  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your role was updated</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(memberName)},</p>
    <p class="text">
      A team admin updated your role in <strong>${escape(teamName)}</strong>.
    </p>

    ${alertMetadata([['Team', teamName], ['Previous role', fmt(oldRole)], ['New role', fmt(newRole)]])}

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Go to Dashboard</a>
    </div>
  `, `You are receiving this because your role in the ${teamName} team on Symplax was changed.`);
}

export function getMemorySpikeTemplate(
  name: string,
  appName: string,
  serverName: string,
  memPercent: number,
  dashboardUrl: string,
) {
  return emailLayout(`
    <h1 class="title">High memory usage</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${name},</p>
    <p class="text">
      We detected high memory usage on your app <strong>${appName}</strong> running on <strong>${serverName}</strong>.
    </p>

    ${alertMetadata([['App', appName], ['Server', serverName], ['Memory usage', `${memPercent.toFixed(0)}%`], ['Alert threshold', '85%']])}


    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardUrl}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">View App</a>
    </div>
  `);
}

export function getAdminCreatedWelcomeTemplate(name: string, tempPassword: string) {
  const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);

  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your account is ready</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${escape(name)},</p>
    <p class="text">
      Your Symplax account has been created by your administrator.
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width: 100%; margin: 24px 0; border-collapse: collapse; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;">
      <tr>
        <td style="padding: 20px 0; text-align: left;">
          <p class="text" style="margin: 0 0 8px; font-size: 13px;">Temporary password</p>
          <p class="title" style="margin: 0; font-family: monospace; font-size: 24px; line-height: 32px; font-weight: 700; letter-spacing: 1px; overflow-wrap: anywhere;">${escape(tempPassword)}</p>
        </td>
      </tr>
    </table>

    <p class="text" style="font-size: 13px;">You must change this password when you first log in.</p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${FRONTEND_URL}/login" class="button" style="padding: 14px 32px; font-size: 16px; display: block; width: 100%; box-sizing: border-box;">Login</a>
    </div>
  `);
}

export function getSystemBackupFailedTemplate(filename: string, _errorMessage: string) {
  const dashboardUrl = `${process.env.FRONTEND_URL || 'https://app.symplax.com'}/admin`;
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">System backup failed</h1>
    <p class="text">
      The automated daily backup of the Symplax database could not be completed.
    </p>

    ${alertMetadata([['Backup', 'Daily database backup'], ['Status', 'Failed'], ['File', filename]])}

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Go to Admin Dashboard</a>
    </div>
  `, `This is an automated infrastructure alert sent to Symplax administrators.`);
}

export function getSlowQueryTemplate(
  name: string,
  dbName: string,
  queries: { pid: string; duration: string; query: string }[],
  dashboardUrl: string,
) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);

  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Slow queries detected</h1>
    <p class="text">Hey ${escape(name)},</p>
    <p class="text">${queries.length === 1 ? 'A query is' : 'Queries are'} taking longer than expected on <strong>${escape(dbName)}</strong>.</p>

    ${alertMetadata([['Database', dbName], ['Slow queries', String(queries.length)], ['Running for', 'More than 10 seconds']])}

    <div style="margin: 28px 0 0;">
      <a href="${escape(dashboardUrl)}" class="button" style="background-color: #10b981; color: #ffffff; border-radius: 8px; text-decoration: none; font-size: 14px; font-weight: 600; padding: 12px 24px; display: block; width: 100%; box-sizing: border-box; text-align: center;">View database</a>
    </div>
  `, `You are receiving this because database monitoring is enabled on your account.`);
}

export function getGraceEmail1Template(name: string, renewUrl: string, planLabel = 'Pro') {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your ${escape(planLabel)} plan has expired</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      You still have full access during your five-day grace period. Your apps are running and your data is safe.
    </p>

    ${alertMetadata([['Plan', planLabel], ['Grace period', '5 days'], ['Access', 'Full access']])}

    <p class="text" style="font-size: 13px;">After five days, your account moves to Free. Automated backups and cron jobs pause, and servers beyond your Free plan limit are locked. Renewing restores them.</p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(renewUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Renew ${escape(planLabel)} Plan</a>
    </div>
  `, `You are receiving this because your Symplax ${planLabel} subscription has expired. Manage billing in your account settings.`);
}

export function getGraceEmail3Template(name: string, renewUrl: string, planLabel = 'Pro') {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Renew in 2 days</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      Your ${escape(planLabel)} plan will move to Free in two days unless you renew.
    </p>

    ${alertMetadata([['Plan', planLabel], ['Time remaining', '2 days'], ['Current access', 'Full access']])}

    <p class="text" style="font-size: 13px;">After two days, automated backups and cron jobs pause, and servers beyond your Free plan limit are locked. Your apps keep running and no data is deleted.</p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(renewUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Renew Now</a>
    </div>
  `, `You are receiving this because your Symplax ${planLabel} subscription has expired. Manage billing in your account settings.`);
}

/**
 * Sent 7 days before a subscription lapses, not after.
 *
 * Every other billing email in this file fires once access is already gone.
 * That was survivable while every plan auto-renewed, since
 * a customer only ever heard from us when a card had actually failed. NGN plans
 * are now one-time payments that nothing renews on the customer's behalf,
 * so without this the first word anyone gets about their renewal arrives after
 * they have lost access.
 *
 * Deliberately calm: blue rather than the amber and red the grace emails use,
 * because at this point nothing is wrong and nothing needs fixing. It is a
 * reminder, and dressing it as a warning would spend the customer's attention
 * on a non-event.
 */
export function getRenewalReminderTemplate(
  name: string,
  planLabel: string,
  daysLeft: number,
  expiryDate: string,
  renewUrl: string,
  autoRenews: boolean
) {
  const dayWord = daysLeft === 1 ? 'day' : 'days';
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your plan renews soon</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      Your Symplax ${escape(planLabel)} plan renews on ${escape(expiryDate)}, in ${daysLeft} ${dayWord}.
      ${
        autoRenews
          ? 'Your card on file will be charged automatically.'
          : 'Renew before then to keep your access.'
      }
    </p>

    ${alertMetadata([['Plan', planLabel], ['Renews on', expiryDate], ['Time remaining', `${daysLeft} ${dayWord}`]])}

    ${autoRenews ? '' : '<p class="text" style="font-size: 13px;">If your plan lapses, you keep full access for five more days. After that, your account moves to Free until you renew.</p>'}

    ${
      autoRenews
        ? ''
        : `<div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(renewUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Renew ${escape(planLabel)} Plan</a>
    </div>`
    }
  `, `You are receiving this because your Symplax ${planLabel} subscription renews soon. Manage billing in your account settings.`);
}

export function getGraceRestoredTemplate(name: string, dashboardUrl: string, planLabel = 'Pro') {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your ${escape(planLabel)} plan is active again</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      Your ${escape(planLabel)} plan is active again. Cron jobs and backup schedules that were paused when it lapsed are running again, and all your servers are unlocked.
    </p>

    ${alertMetadata([['Plan', planLabel], ['Status', 'Active'], ['Access', 'Fully restored']])}

    <div style="margin: 28px 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="background-color: #10b981; color: #ffffff; border-radius: 8px; text-decoration: none; font-weight: 600; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Go to Dashboard</a>
    </div>
  `, `Thank you for renewing your Symplax ${planLabel} plan.`);
}

export function getPaymentFailedTemplate(name: string, planName: string, billingUrl: string) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Payment failed</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      We could not renew your <strong>${escape(planName)}</strong> plan. Update your payment method or renew manually.
    </p>

    ${alertMetadata([['Plan', planName], ['Payment status', 'Failed'], ['Access', 'Available during grace period']])}

    <p class="text" style="font-size: 13px;">Your access remains available during your current grace period. Renew before it ends to avoid restrictions.</p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(billingUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Update Payment Method</a>
    </div>
  `, `You are receiving this because a recurring charge for your Symplax ${planName} subscription failed. Manage billing in your account settings.`);
}

export function getVpsProvisioningFailedTemplate(name: string, tierName: string, _reason: string, serversUrl: string) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Server setup failed</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      We could not finish setting up your <strong>${escape(tierName)}</strong> VPS. Nothing further has been charged, and any resources we started creating have been cleaned up.
    </p>

    ${alertMetadata([['Server plan', tierName], ['Setup status', 'Failed'], ['Additional charge', 'None']])}

    <p class="text">
      You can retry the setup any time from your Servers page. No need to pay again.
    </p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(serversUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Retry Setup</a>
    </div>
  `, `You are receiving this because a Symplax VPS purchase failed to provision. Contact support if retrying doesn't resolve it.`);
}

export function getVpsReadyTemplate(
  name: string,
  serverName: string,
  serverIp: string,
  rootPassword: string | null,
  planName: string,
  specs: string,
  os: string,
  location: string,
  flagEmoji: string,
  dashboardUrl: string,
) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  const details: [string, string][] = [
    ['Server', serverName],
    ['Plan', planName],
    ['Specs', specs],
    ['Operating system', os],
    ['Location', `${flagEmoji} ${location}`],
    ['IP address', serverIp],
    ['Username', 'root'],
  ];
  if (rootPassword) details.push(['Temporary password', rootPassword]);

  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your server is ready</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      <strong>${escape(serverName)}</strong> is ready to use.
    </p>

    ${alertMetadata(details)}

    ${
      rootPassword
        ? '<p class="text" style="font-size: 13px;">Store this password safely and change it if you believe it may have been exposed.</p>'
        : ''
    }

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Manage this server</a>
    </div>
  `, `You're receiving this because you just provisioned a VPS through Symplax. Keep your login details private, our support team will never ask for them.`);
}

export function getLowBalanceTemplate(name: string, runwayHours: number, multipleServers: boolean, dashboardUrl: string) {
  const hoursLabel = `${runwayHours} hour${runwayHours === 1 ? '' : 's'}`;
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your wallet balance is low</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      At your current usage, your wallet has about <strong>${hoursLabel}</strong> left before your PAYG server${multipleServers ? 's are' : ' is'} paused.
    </p>

    ${alertMetadata([['Estimated runway', hoursLabel], ['Affected servers', multipleServers ? 'Multiple PAYG servers' : 'One PAYG server'], ['After balance runs out', 'Server pauses automatically']])}

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Top Up Wallet</a>
    </div>
  `, `You are receiving this because you have an active pay-as-you-go server on Symplax. Manage billing from your dashboard.`);
}

export function getServerPausedTemplate(name: string, serverName: string, dashboardUrl: string, keptForDays: number) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your server is paused</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      <strong>${escape(serverName)}</strong> was paused because your wallet balance ran out.
    </p>

    ${alertMetadata([['Server', serverName], ['Status', 'Paused'], ['Resume deadline', `Within ${keptForDays} days`]])}

    <p class="text" style="font-size: 13px;">Top up within ${keptForDays} days to resume it automatically. After that, the server and everything on it, including its databases, is deleted. We keep a copy for 30 days, so contact support if you need it back.</p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Top Up Now</a>
    </div>
  `, `You are receiving this because a Symplax PAYG server on your account was paused for non-payment.`);
}

/** Sent to a paused server's owner with 3 days, then 1 day, left before it is deleted. */
export function getServerDeletionWarningTemplate(name: string, serverName: string, dashboardUrl: string, daysLeft: number, deletesAt: Date) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  const when = daysLeft <= 1 ? 'within 24 hours' : `in ${daysLeft} days`;
  const date = deletesAt.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">Your server will be deleted ${when}</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      <strong>${escape(serverName)}</strong> is still paused because your wallet balance ran out. If it is not topped up, the server and everything on it, including its apps and databases, will be deleted ${when}.
    </p>

    ${alertMetadata([['Server', serverName], ['Status', 'Paused'], ['Deleted on', date]])}

    <p class="text" style="font-size: 13px;">Any top-up turns it back on automatically, with everything as you left it. You do not need to do anything else.</p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Top Up Now</a>
    </div>
  `, `You are receiving this because a Symplax PAYG server on your account is paused for non-payment.`);
}

// Doesn't use emailLayout/the shared <style> block on purpose - confirmed live
// (real send, real inbox) that Zoho strips <style> blocks entirely, and that
// Gmail doesn't reliably support flexbox, which is what broke this email's
// header/spec-row layout the first two times it was actually sent. Every
// rule here is an inline style="..." attribute and every layout is a
// <table>, both confirmed working across Gmail/Zoho/Outlook via real test
// sends. The <center> tag (not align="center"/text-align:center, confirmed
// via an isolated render that those don't actually center a nested table in
// current Chrome) is what keeps the card centered instead of flush left.
// No <style> block (Zoho strips it) but still needs a real <head> with a
// viewport meta tag - omitting that entirely (confirmed live) is what left
// mobile clients with no responsive hint at all, squashing the full-width
// button and the header's right-aligned label against the logo. The card
// itself stays width="100%" + max-width:600px (fluid down to phone width),
// not a fixed width="600" - a fixed pixel width doesn't reflow on a narrow
// screen, which is what broke the two mobile-only issues above.
export function getPaygAnnouncementTemplate(name: string, ctaUrl: string, connectUrl: string) {
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;">
    <tr>
      <td style="padding:16px 12px;">
  <center>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:12px;border:1px solid #e2e8f0;">
    <tr>
      <td style="padding:28px 28px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="vertical-align:middle;">
              <img src="https://res.cloudinary.com/dioiyb833/image/upload/v1773764909/symplax-icon_wmmdcc.png" alt="Symplax" width="32" height="32" style="width:32px;height:32px;vertical-align:middle;display:inline-block;border:0;" />
            </td>
            <td align="right" style="vertical-align:middle;text-align:right;">
              <span style="font-size:10px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#059669;white-space:nowrap;">Product update</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 28px 40px;text-align:center;">
        <img src="https://res.cloudinary.com/dioiyb833/image/upload/v1786270090/payg-email-buddy_lxtkmn.png" alt="Symplax Buddy launching a server" width="152" style="width:152px;height:auto;margin:4px auto;display:block;border:0;" />

        <h1 style="margin:4px 0 22px;font-size:28px;line-height:1.2;font-weight:800;letter-spacing:-0.02em;">
          <span style="color:#1e293b;">You asked.</span><br />
          <span style="color:#059669;">We built it.</span>
        </h1>

        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="text-align:left;">
          <tr><td>
            <p style="margin:0 0 14px;font-size:16px;font-weight:600;color:#1e293b;">Hey ${name},</p>
            <p style="margin:0 0 6px;font-size:15px;line-height:24px;color:#475569;">Quick update from David, founder of Symplax.</p>
            <p style="margin:0 0 6px;font-size:15px;line-height:24px;color:#475569;">When you signed up, we asked if you had a VPS.</p>
            <p style="margin:0 0 6px;font-size:15px;line-height:24px;color:#059669;font-weight:700;">Most of you said no.</p>
            <p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#475569;">So we built the fix.</p>

            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f0fdfa;border:1px solid #99f6e4;border-radius:12px;margin:24px 0;">
              <tr><td style="padding:24px 26px;">
                <p style="margin:0 0 16px;font-size:15px;font-weight:700;color:#0f766e;">Your own VPS</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="padding:9px 0;font-size:13.5px;color:#0d9488;text-align:left;">Starting from</td>
                    <td style="padding:9px 0;font-size:22px;font-weight:800;color:#0f766e;text-align:right;">₦20/hour</td>
                  </tr>
                  <tr>
                    <td style="padding:9px 0;border-top:1px solid rgba(15,118,110,0.1);font-size:13.5px;color:#0d9488;text-align:left;">Time to live</td>
                    <td style="padding:9px 0;border-top:1px solid rgba(15,118,110,0.1);font-size:14.5px;font-weight:700;color:#134e4a;text-align:right;">~60 seconds</td>
                  </tr>
                  <tr>
                    <td style="padding:9px 0;border-top:1px solid rgba(15,118,110,0.1);font-size:13.5px;color:#0d9488;text-align:left;">Commitment</td>
                    <td style="padding:9px 0;border-top:1px solid rgba(15,118,110,0.1);font-size:14.5px;font-weight:700;color:#134e4a;text-align:right;">None, delete anytime</td>
                  </tr>
                </table>
              </td></tr>
            </table>

            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 26px;">
              <tr><td>
                <a href="${ctaUrl}" style="background-color:#10b981;color:#ffffff;padding:14px 0;border-radius:8px;text-decoration:none;font-size:15px;font-weight:600;display:block;width:100%;text-align:center;box-sizing:border-box;">Get your server now</a>
              </td></tr>
            </table>

            <p style="margin:0 0 22px;font-size:13px;line-height:20px;color:#64748b;">Already have a server? <a href="${connectUrl}" style="color:#059669;text-decoration:none;font-weight:600;">Connect it to Symplax</a> like before, nothing changed there.</p>

            <p style="margin:0 0 22px;font-size:15px;line-height:24px;color:#475569;">Thanks for being an early user. This one's for you.</p>

            <hr style="border:none;border-top:1px solid #f1f5f9;margin:0 0 20px;" />
            <p style="margin:0;font-size:15px;font-weight:700;color:#1e293b;">David</p>
            <p style="margin:2px 0 0;font-size:13px;color:#94a3b8;">Founder, Symplax</p>
          </td></tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:0 28px 32px;text-align:center;">
        <p style="margin:0;font-size:13px;color:#94a3b8;line-height:20px;border-top:1px solid #f1f5f9;padding-top:24px;">
          This email was sent to you because you're a valued member of the Symplax community.
          Our support team will never ask for your password in an email.
          <br /><br />
          &copy; 2026 Symplax. All rights reserved.
        </p>
      </td>
    </tr>
  </table>
  </center>
      </td>
    </tr>
  </table>
  </body>
  </html>
`;
}

/**
 * Marketplace launch announcement.
 *
 * Deliberately not the PAYG template's shape. That one led with a price because
 * the news was a price. This is going to people who already pay us, so telling
 * them what Metabase costs elsewhere argues a case they have already accepted.
 * What they do not know is what any of these six things actually are, so every
 * entry says what it does and nothing else.
 *
 * Layout follows the newsletter pattern rather than the centred-card one: a
 * full-bleed landscape banner, then content, then footer.
 *
 * No headline above the greeting. A title followed by "Hey Dave" reads as an
 * article that then restarts as a letter, and the subheading under it said the
 * same thing the first paragraph says anyway. It is a letter, so it opens like
 * one; the only heading is the one over the list, where a label genuinely helps.
 */
export function getMarketplaceAnnouncementTemplate(name: string, ctaUrl: string) {
  const apps: [string, string][] = [
    ['Ghost', 'Publishing. Write posts, send newsletters, and take paid subscriptions from your own site.'],
    ['n8n', 'Automation. Wire your tools together and let workflows run on their own, without writing glue code.'],
    ['Metabase', 'Dashboards. Point it at a database and ask questions by clicking, then save the answers as charts.'],
    ['Meilisearch', 'Search. Fast, typo tolerant search you drop into your own app, with an API key for the browser.'],
    ['Vaultwarden', 'Passwords. Your own vault, used through the official Bitwarden apps on every device.'],
    ['Uptime Kuma', 'Monitoring. Watch your sites and get told the moment one of them stops answering.'],
  ];
  const rows = apps
    .map(
      ([app, detail], i) => `
              <tr>
                <td style="padding:${i === 0 ? '0' : '18px'} 0 0;">
                  ${i === 0 ? '' : '<div class="divider" style="border-top:1px solid #f1f5f9;margin:0 0 18px;"></div>'}
                  <p style="margin:0 0 4px;font-size:15px;font-weight:700;color:#0f172a;" class="t-strong">${app}</p>
                  <p style="margin:0;font-size:14px;line-height:22px;color:#64748b;" class="t-body">${detail}</p>
                </td>
              </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <style>
      :root { color-scheme: light dark; supported-color-schemes: light dark; }
      @media only screen and (max-width: 600px) {
        .wrap { padding: 0 !important; }
        .card { border-radius: 0 !important; border-left: 0 !important; border-right: 0 !important; }
        .pad { padding-left: 20px !important; padding-right: 20px !important; }
        .pad-t { padding-top: 24px !important; }
        .list-box { background-color: #ffffff !important; border: 0 !important; border-radius: 0 !important; }
        .list-pad { padding: 0 !important; }
        .list-wrap { padding-top: 20px !important; }
        .list-label { margin-bottom: 14px !important; }
      }
      @media (prefers-color-scheme: dark) {
        .body-bg { background-color: #0b0f0d !important; }
        .card { background-color: #131917 !important; border-color: #262f2b !important; }
        .list-box { background-color: #1a211e !important; border-color: #262f2b !important; }
        .t-strong { color: #e6ece9 !important; }
        .t-body { color: #b4c0bb !important; }
        .t-muted { color: #7e8c86 !important; }
        .rule { border-color: #262f2b !important; }
        .divider { border-color: #262f2b !important; }
        .btn { background-color: #34d399 !important; color: #052e22 !important; }
      }
    </style>
  </head>
  <body class="body-bg" style="margin:0;padding:0;background-color:#eef2f5;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#eef2f5;opacity:0;">Six apps you can install on your own server in one click. Ghost, n8n, Metabase, Meilisearch, Vaultwarden and Uptime Kuma.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="body-bg" style="background-color:#eef2f5;">
    <tr>
      <td class="wrap" style="padding:16px 12px;">
  <center>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" class="card" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
    <tr>
      <td style="padding:0;font-size:0;line-height:0;">
        <img src="https://res.cloudinary.com/dioiyb833/image/upload/w_1200,f_auto,q_auto/v1788034212/budyemail_psi9hg.png" alt="Symplax Buddy presenting six apps" width="600" style="width:100%;max-width:600px;height:auto;display:block;border:0;" />
      </td>
    </tr>
    <tr>
      <td class="pad pad-t" style="padding:32px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td>
            <span style="font-size:10px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#059669;">Product update</span>
            <p style="margin:14px 0 12px;font-size:16px;font-weight:600;color:#0f172a;" class="t-strong">Hey ${name},</p>
            <p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#334155;" class="t-body">Quick update from David, founder of Symplax.</p>
            <p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#334155;" class="t-body">Until now, getting something running on Symplax meant connecting a repository and waiting for a build. That is still there, but a lot of the time you just want a tool, not a deployment.</p>
            <p style="margin:0;font-size:15px;line-height:24px;color:#334155;" class="t-body">So the marketplace is live, with six apps you can install on your own server in one click.</p>
          </td></tr>
        </table>
      </td>
    </tr>
    <tr>
      <td class="pad pad-t list-wrap" style="padding:24px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="list-box" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;">
          <tr><td class="list-pad" style="padding:22px 24px;">
            <p class="list-label" style="margin:0 0 18px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;" class="t-muted">In the marketplace today</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}
            </table>
          </td></tr>
        </table>
      </td>
    </tr>
    <tr>
      <td class="pad pad-t" style="padding:24px 32px 0;">
        <p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#334155;" class="t-body">Pick one, pick a server, and Symplax handles the rest. It provisions any database the app needs, wires the credentials in, points a subdomain at it with HTTPS, and checks the app is genuinely healthy before sending it any traffic.</p>
        <p style="margin:0 0 20px;font-size:15px;line-height:24px;color:#334155;" class="t-body">They run on a server you already have, so the second one costs you almost nothing.</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
          <tr><td bgcolor="#10b981" class="btn" style="background-color:#10b981;border-radius:8px;">
            <a href="${ctaUrl}" class="btn" style="background-color:#10b981;color:#ffffff;padding:14px 0;border-radius:8px;text-decoration:none;font-size:15px;font-weight:600;display:block;width:100%;text-align:center;box-sizing:border-box;">Open the marketplace</a>
          </td></tr>
        </table>
        <p style="margin:0 0 24px;font-size:15px;line-height:24px;color:#334155;" class="t-body">More are on the way. Reply and tell me what you want next, I read every one.</p>
        <hr class="rule" style="border:none;border-top:1px solid #f1f5f9;margin:0 0 20px;" />
        <p style="margin:0;font-size:15px;font-weight:700;color:#0f172a;" class="t-strong">David</p>
        <p style="margin:2px 0 0;font-size:13px;color:#94a3b8;" class="t-muted">Founder, Symplax</p>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 32px 32px;text-align:center;">
        <p style="margin:0;font-size:12.5px;color:#94a3b8;line-height:20px;border-top:1px solid #f1f5f9;padding-top:24px;" class="t-muted rule">
          You are receiving this because you have a Symplax account.
          Our support team will never ask for your password in an email.
          <br /><br />
          &copy; 2026 Symplax. All rights reserved.
        </p>
      </td>
    </tr>
  </table>
  </center>
      </td>
    </tr>
  </table>
  </body>
  </html>
`;
}

/**
 * Tell a giveaway winner what they just got.
 *
 * Deliberately not getWalletTopupReceiptTemplate. That one says "Payment
 * received", "Date paid" and carries Order/OrderDelivered schema markup so
 * Gmail files it as a purchase, all of which would be false here: nobody paid.
 * A receipt for money that never moved is the kind of email that gets a
 * screenshot and a question, not a thank-you.
 *
 * It says what the credit is FOR and what happens when it ends, because an
 * unexplained balance is genuinely confusing. The wallet drains by the hour
 * while a server runs, so a winner who thinks it is permanent finds out when
 * their server pauses. Saying so now costs a sentence.
 */
export function getGiveawayWonTemplate(
  name: string,
  amount: number,
  currency: 'NGN' | 'USD',
  tierName: string,
  months: number,
  planName: string,
  planEndsOn: string,
  dashboardUrl: string,
) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  // toLocaleString() alone drops a trailing zero, so 43783.20 renders as
  // "43,783.2", which reads like a typo in the one number the email is about.
  const formattedAmount =
    currency === 'NGN'
      ? `NGN ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : `$${amount.toFixed(2)} USD`;

  const details: [string, string][] = [
    ['Wallet credit', formattedAmount],
    ['Covers', `A ${tierName} server for about ${months} months`],
    ['Plan', `${planName}, until ${planEndsOn}`],
  ];

  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">You won the giveaway</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      You are one of the three developers I picked for the Symplax community giveaway.
      Your account is set up and there is nothing to pay.
    </p>

    ${alertMetadata(details)}

    <p class="text">
      Head to your dashboard and spin up a ${escape(tierName)} server whenever you are ready.
      Your wallet covers it, so there is no card to add.
    </p>
    <p class="text" style="font-size: 13px; color: #64748b;">
      Servers bill from your wallet by the hour, so the credit runs down while one is
      running. You will get a heads up well before it gets low, and nothing is deleted
      without warning.
    </p>

    <div style="margin: 28px 0 0; text-align: center;">
      <a href="${escape(dashboardUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Open your dashboard</a>
    </div>

    <p class="text" style="margin-top: 28px;">
      Build something good with it, and tell me how it goes. I read every reply.
    </p>
    <p class="text" style="font-weight: 600; color: #1e293b; margin-top: 16px;">David</p>
  `, `You're receiving this because you won the Symplax community giveaway. Questions? Just reply to this email.`);
}

/**
 * September product update: three ways to get something running.
 *
 * Deliberately framed by what each one removes rather than what it adds. Every
 * feature here exists because "connect a repository and wait for a build" was
 * the only door in, and three groups of people were standing outside it: those
 * whose app is already an image, those whose project is already described by a
 * compose file, and those who already have things running on a server.
 */
export function getSeptemberUpdateTemplate(name: string, ctaUrl: string) {
  const features: [string, string, string][] = [
    [
      'Deploy any Docker image',
      'Paste an image and go. Symplax pulls it, reads the port off the image itself, keeps any volume it declares, and checks it answers before sending it traffic. Docker Hub, GHCR, or your own registry.',
      'No repository. No Dockerfile. No build.',
    ],
    [
      'Import a docker-compose file',
      'Point Symplax at a repository with a compose file and it reads what the file describes: your app, and the databases it talks to. It provisions each database, rewrites the connection details to the real ones, and deploys the app once they are all up.',
      'An app with Postgres and Redis, in one go.',
    ],
    [
      'See what is already on your server',
      'Connect a server and Symplax now shows what is running on it: Docker containers, PM2 processes and system services. Anything it can manage, you can add with one click, without touching the container.',
      'Bring what you already have, instead of starting over.',
    ],
  ];
  const rows = features
    .map(
      ([title, detail, kicker], i) => `
              <tr>
                <td style="padding:${i === 0 ? '0' : '18px'} 0 0;">
                  ${i === 0 ? '' : '<div class="divider" style="border-top:1px solid #f1f5f9;margin:0 0 18px;"></div>'}
                  <p style="margin:0 0 4px;font-size:15px;font-weight:700;color:#0f172a;" class="t-strong">${title}</p>
                  <p style="margin:0 0 6px;font-size:14px;line-height:22px;color:#64748b;" class="t-body">${detail}</p>
                  <p style="margin:0;font-size:13px;line-height:20px;color:#94a3b8;" class="t-muted">${kicker}</p>
                </td>
              </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <style>
      :root { color-scheme: light dark; supported-color-schemes: light dark; }
      @media only screen and (max-width: 600px) {
        .wrap { padding: 0 !important; }
        .card { border-radius: 0 !important; border-left: 0 !important; border-right: 0 !important; }
        .pad { padding-left: 20px !important; padding-right: 20px !important; }
        .pad-t { padding-top: 24px !important; }
        .list-box { background-color: #ffffff !important; border: 0 !important; border-radius: 0 !important; }
        .list-pad { padding: 0 !important; }
        .list-wrap { padding-top: 20px !important; }
        .list-label { margin-bottom: 14px !important; }
      }
      @media (prefers-color-scheme: dark) {
        .body-bg { background-color: #0b0f0d !important; }
        .card { background-color: #131917 !important; border-color: #262f2b !important; }
        .list-box { background-color: #1a211e !important; border-color: #262f2b !important; }
        .t-strong { color: #e6ece9 !important; }
        .t-body { color: #b4c0bb !important; }
        .t-muted { color: #7e8c86 !important; }
        .rule { border-color: #262f2b !important; }
        .divider { border-color: #262f2b !important; }
      }
    </style>
  </head>
  <body class="body-bg" style="margin:0;padding:0;background-color:#eef2f5;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#eef2f5;opacity:0;">Deploy any Docker image, import a docker-compose file, and see what is already running on your server.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="body-bg" style="background-color:#eef2f5;">
    <tr>
      <td class="wrap" style="padding:16px 12px;">
  <center>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" class="card" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
    <tr>
      <td style="padding:0;font-size:0;line-height:0;">
        <img src="https://res.cloudinary.com/dioiyb833/image/upload/w_1200,f_auto,q_auto/v1788034212/budyemail_psi9hg.png" alt="Symplax Buddy" width="600" style="width:100%;max-width:600px;height:auto;display:block;border:0;" />
      </td>
    </tr>
    <tr>
      <td class="pad pad-t" style="padding:32px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td>
            <span style="font-size:10px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#059669;">Product update</span>
            <p style="margin:14px 0 12px;font-size:16px;font-weight:600;color:#0f172a;" class="t-strong">Hey ${name},</p>
            <p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#334155;" class="t-body">Quick update from David, founder of Symplax.</p>
            <p style="margin:0;font-size:15px;line-height:24px;color:#334155;" class="t-body">Until now there was one way in: connect a repository and wait for a build. That works, but it left a lot of people outside. Three new ways to get something running.</p>
          </td></tr>
        </table>
      </td>
    </tr>
    <tr>
      <td class="pad pad-t list-wrap" style="padding:24px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="list-box" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;">
          <tr><td class="list-pad" style="padding:22px 24px;">
            <p class="list-label t-muted" style="margin:0 0 18px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;">New this month</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}
            </table>
          </td></tr>
        </table>
      </td>
    </tr>
    <tr>
      <td class="pad pad-t" style="padding:24px 32px 0;">
        <p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#334155;" class="t-body">Everything else works the same as before: a subdomain with HTTPS, health checks before traffic moves, and a rollback if a deploy goes wrong.</p>
        <p style="margin:0 0 20px;font-size:15px;line-height:24px;color:#334155;" class="t-body">And if you do not have a server yet, you can start one from inside Symplax. There is a range of sizes now, from a small box for a single app up to sixteen cores and 32GB, all billed by the hour from your wallet. Spin one up, and delete it when you are done.</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
          <tr><td bgcolor="#10b981" class="btn" style="background-color:#10b981;border-radius:8px;">
            <a href="${ctaUrl}" class="btn" style="background-color:#10b981;color:#ffffff;padding:14px 0;border-radius:8px;text-decoration:none;font-size:15px;font-weight:600;display:block;width:100%;text-align:center;box-sizing:border-box;">Deploy something</a>
          </td></tr>
        </table>
        <p style="margin:0 0 24px;font-size:15px;line-height:24px;color:#334155;" class="t-body">If something here does not work the way you expect, reply and tell me. I read every one.</p>
        <hr class="rule" style="border:none;border-top:1px solid #f1f5f9;margin:0 0 20px;" />
        <p style="margin:0;font-size:15px;font-weight:700;color:#0f172a;" class="t-strong">David</p>
        <p style="margin:2px 0 0;font-size:13px;color:#94a3b8;" class="t-muted">Founder, Symplax</p>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 32px 32px;text-align:center;">
        <p style="margin:0;font-size:12.5px;color:#94a3b8;line-height:20px;border-top:1px solid #f1f5f9;padding-top:24px;" class="t-muted rule">
          You are receiving this because you have a Symplax account.
          Our support team will never ask for your password in an email.
          <br /><br />
          &copy; 2026 Symplax. All rights reserved.
        </p>
      </td>
    </tr>
  </table>
  </center>
      </td>
    </tr>
  </table>
  </body>
  </html>
`;
}

/**
 * Plain-text twin of the September update.
 *
 * Written rather than stripped from the HTML. A regex-stripped version reads
 * like a broken web page, and the point of this part is that it reads like a
 * message someone typed. Same substance, same order, no markup.
 */
export function getSeptemberUpdateText(name: string, ctaUrl: string) {
  return `Hey ${name},

Quick update from David, founder of Symplax.

Until now there was one way in: connect a repository and wait for a build.
That works, but it left a lot of people outside. Three new ways to get
something running.

DEPLOY ANY DOCKER IMAGE
Paste an image and go. Symplax pulls it, reads the port off the image itself,
keeps any volume it declares, and checks it answers before sending it traffic.
Docker Hub, GHCR, or your own registry. No repository, no Dockerfile, no build.

IMPORT A DOCKER-COMPOSE FILE
Point Symplax at a repository with a compose file and it reads what the file
describes: your app, and the databases it talks to. It provisions each
database, rewrites the connection details to the real ones, and deploys the app
once they are all up. An app with Postgres and Redis, in one go.

SEE WHAT IS ALREADY ON YOUR SERVER
Connect a server and Symplax now shows what is running on it: Docker
containers, PM2 processes and system services. Anything it can manage, you can
add with one click, without touching the container.

Everything else works the same as before: a subdomain with HTTPS, health checks
before traffic moves, and a rollback if a deploy goes wrong.

And if you do not have a server yet, you can start one from inside Symplax.
There is a range of sizes now, from a small box for a single app up to sixteen
cores and 32GB, all billed by the hour from your wallet. Spin one up, and
delete it when you are done.

${ctaUrl}

If something here does not work the way you expect, reply and tell me. I read
every one.

David
Founder, Symplax

You are receiving this because you have a Symplax account.
`;
}

/**
 * The monthly product update, as a layout: the Buddy banner, a few paragraphs, a
 * "New this month" card and one button, in September's design.
 *
 * September's template was written out by hand and stays as it was sent. From
 * October each month passes its words here, so a new edition is copy, not markup.
 */
interface ProductUpdate {
  preheader: string;
  intro: string[];
  features: [string, string, string][];
  after: string[];
  ctaLabel: string;
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** `code` in copy becomes inline code; everything else is escaped. */
const rich = (t: string) => esc(t).replace(/`([^`]+)`/g, '<code style="font-family:ui-monospace,Menlo,monospace;font-size:13px;background-color:#f1f5f9;border-radius:4px;padding:1px 5px;color:#0f172a;" class="t-strong">$1</code>');

function productUpdateHtml(name: string, ctaUrl: string, u: ProductUpdate) {
  const p = (t: string, last = false) => `<p style="margin:0 0 ${last ? '0' : '12px'};font-size:15px;line-height:24px;color:#334155;" class="t-body">${rich(t)}</p>`;
  const rows = u.features.map(([title, detail, kicker], i) => `
              <tr>
                <td style="padding:${i === 0 ? '0' : '18px'} 0 0;">
                  ${i === 0 ? '' : '<div class="divider" style="border-top:1px solid #f1f5f9;margin:0 0 18px;"></div>'}
                  <p style="margin:0 0 4px;font-size:15px;font-weight:700;color:#0f172a;" class="t-strong">${esc(title)}</p>
                  <p style="margin:0 0 6px;font-size:14px;line-height:22px;color:#64748b;" class="t-body">${rich(detail)}</p>
                  <p style="margin:0;font-size:13px;line-height:20px;color:#94a3b8;" class="t-muted">${rich(kicker)}</p>
                </td>
              </tr>`).join('');
  return `<!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <style>
      :root { color-scheme: light dark; supported-color-schemes: light dark; }
      @media only screen and (max-width: 600px) {
        .wrap { padding: 0 !important; }
        .card { border-radius: 0 !important; border-left: 0 !important; border-right: 0 !important; }
        .pad { padding-left: 20px !important; padding-right: 20px !important; }
        .pad-t { padding-top: 24px !important; }
        .list-box { background-color: #ffffff !important; border: 0 !important; border-radius: 0 !important; }
        .list-pad { padding: 0 !important; }
        .list-wrap { padding-top: 20px !important; }
        .list-label { margin-bottom: 14px !important; }
      }
      @media (prefers-color-scheme: dark) {
        .body-bg { background-color: #0b0f0d !important; }
        .card { background-color: #131917 !important; border-color: #262f2b !important; }
        .list-box { background-color: #1a211e !important; border-color: #262f2b !important; }
        .t-strong { color: #e6ece9 !important; }
        .t-body { color: #b4c0bb !important; }
        .t-muted { color: #7e8c86 !important; }
        .rule { border-color: #262f2b !important; }
        .divider { border-color: #262f2b !important; }
        code { background-color: #262f2b !important; }
      }
    </style>
  </head>
  <body class="body-bg" style="margin:0;padding:0;background-color:#eef2f5;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#eef2f5;opacity:0;">${esc(u.preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="body-bg" style="background-color:#eef2f5;">
    <tr>
      <td class="wrap" style="padding:16px 12px;">
  <center>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" class="card" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
    <tr>
      <td style="padding:0;font-size:0;line-height:0;">
        <img src="https://res.cloudinary.com/dioiyb833/image/upload/w_1200,f_auto,q_auto/v1788034212/budyemail_psi9hg.png" alt="Symplax Buddy" width="600" style="width:100%;max-width:600px;height:auto;display:block;border:0;" />
      </td>
    </tr>
    <tr>
      <td class="pad pad-t" style="padding:32px 32px 0;">
        <p style="margin:0 0 12px;font-size:16px;font-weight:600;color:#0f172a;" class="t-strong">Hey ${esc(name)},</p>
        ${u.intro.map((t, i) => p(t, i === u.intro.length - 1)).join('\n        ')}
      </td>
    </tr>
    <tr>
      <td class="pad pad-t list-wrap" style="padding:24px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="list-box" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;">
          <tr><td class="list-pad" style="padding:22px 24px;">
            <p class="list-label t-muted" style="margin:0 0 18px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;">New this month</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}
            </table>
          </td></tr>
        </table>
      </td>
    </tr>
    <tr>
      <td class="pad pad-t" style="padding:24px 32px 0;">
        ${u.after.map((t) => p(t)).join('\n        ')}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;">
          <tr><td bgcolor="#10b981" class="btn" style="background-color:#10b981;border-radius:8px;">
            <a href="${ctaUrl}" class="btn" style="background-color:#10b981;color:#ffffff;padding:14px 0;border-radius:8px;text-decoration:none;font-size:15px;font-weight:600;display:block;width:100%;text-align:center;box-sizing:border-box;">${esc(u.ctaLabel)}</a>
          </td></tr>
        </table>
        <p style="margin:0 0 24px;font-size:15px;line-height:24px;color:#334155;" class="t-body">If something here does not work the way you expect, reply and tell me. I read every one.</p>
        <hr class="rule" style="border:none;border-top:1px solid #f1f5f9;margin:0 0 20px;" />
        <p style="margin:0;font-size:15px;font-weight:700;color:#0f172a;" class="t-strong">David</p>
        <p style="margin:2px 0 0;font-size:13px;color:#94a3b8;" class="t-muted">Founder, Symplax</p>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 32px 32px;text-align:center;">
        <p style="margin:0;font-size:12.5px;color:#94a3b8;line-height:20px;border-top:1px solid #f1f5f9;padding-top:24px;" class="t-muted rule">
          You are receiving this because you have a Symplax account.
          Our support team will never ask for your password in an email.
          <br /><br />
          &copy; 2026 Symplax. All rights reserved.
        </p>
      </td>
    </tr>
  </table>
  </center>
      </td>
    </tr>
  </table>
  </body>
  </html>
`;
}

function productUpdateText(name: string, ctaUrl: string, u: ProductUpdate) {
  const wrap = (t: string) => t.replace(/`/g, '').replace(/(.{1,78})(\s+|$)/g, '$1\n').trim();
  return [
    `Hey ${name},`,
    ...u.intro.map(wrap),
    ...u.features.map(([title, detail, kicker]) => `${title.toUpperCase()}\n${wrap(`${detail} ${kicker}`)}`),
    ...u.after.map(wrap),
    ctaUrl,
    wrap('If something here does not work the way you expect, reply and tell me. I read every one.'),
    'David\nFounder, Symplax',
    'You are receiving this because you have a Symplax account.',
  ].join('\n\n') + '\n';
}

/**
 * October product update. Leads with moving off other platforms, the first
 * feature aimed at bringing people in, and stays honest that some secrets have to
 * be pasted again. Buddy second, then the CLI and editors, then reliability.
 */
const OCTOBER: ProductUpdate = {
  preheader: 'Move your apps off Railway, DigitalOcean and Vercel, meet Buddy, and deploy from your terminal or editor.',
  intro: ['Quick update from David, founder of Symplax. October was a big one.'],
  features: [
    [
      'Move your apps onto your own server',
      'Bring a project over from Railway, DigitalOcean or Vercel in a few clicks. Symplax reads your apps, their settings and environment variables, and deploys them on a server you own.',
      'Some secret values those platforms will not hand out, so Symplax tells you exactly which ones to paste in.',
    ],
    [
      'Meet Buddy',
      'There is now an AI inside your dashboard. Ask it in plain words: "why did my last deploy fail?", "show me the logs of my api", "create a Postgres database for my app". It reads your logs, explains what broke and makes the fix.',
      'In "Ask first" mode it waits for your OK before it changes anything. It runs on your own Anthropic key, so Symplax charges nothing for it.',
    ],
    [
      'Deploy from your terminal, or your editor',
      'The Symplax CLI is out: `npx symplax login`, then `symplax deploy`. Claude Code, Cursor and Codex can use Symplax too, with one setup command.',
      'Scoped API keys let your scripts and CI do the same, with only the permissions you choose.',
    ],
    [
      'Fewer surprises',
      'Symplax now checks your apps from the outside every minute and emails you if one goes down. New apps get HTTPS the moment they go live, and a failed deploy tells you why in plain words.',
      'You can also roll back to any earlier version, not just the last one.',
    ],
  ],
  after: [
    'If you do not have a server yet, you can now buy as many as you like on the free plan, billed by the hour from your wallet.',
    'Everything is documented at docs.symplax.com.',
  ],
  ctaLabel: 'Try Buddy',
};

export const getOctoberUpdateTemplate = (name: string, ctaUrl: string) => productUpdateHtml(name, ctaUrl, OCTOBER);
export const getOctoberUpdateText = (name: string, ctaUrl: string) => productUpdateText(name, ctaUrl, OCTOBER);

/** November product update. Leads with Self-Hosted and the code being public. */
const NOVEMBER: ProductUpdate = {
  preheader: 'Run Symplax on your own server, add workers and bots, bring your data with you, and domains that look after themselves.',
  intro: ['Quick update from David, founder of Symplax. The big one this time: you can now run Symplax on your own server, and the code is public.'],
  features: [
    [
      'Symplax Self-Hosted (beta)',
      'Install the whole dashboard on your own server with one command. It updates with one click and can back itself up.',
      'The code is on GitHub at github.com/symplax/symplax, under AGPL-3.0.',
    ],
    [
      'Workers and background apps',
      'Run queues and other always-on processes next to your app, or deploy a bot that has no website at all.',
      'If a new version of a bot does not stay up, the previous one keeps running.',
    ],
    [
      'Bring your data with you',
      'Import an existing database from another provider into Symplax, and link a database to your app from its own page.',
      'Postgres now has SSL, for new and existing databases.',
    ],
    [
      'Domains that look after themselves',
      'www redirects to your domain, or the reverse, and we check your DNS while you type it.',
      'Certificates renew on their own.',
    ],
  ],
  after: [
    'Also: Laravel apps now build properly, build logs play live, a missing branch or variable is named clearly, and if a paid server pauses you have 7 days before anything is deleted.',
  ],
  ctaLabel: 'Open your dashboard',
};

export const getNovemberUpdateTemplate = (name: string, ctaUrl: string) => productUpdateHtml(name, ctaUrl, NOVEMBER);
export const getNovemberUpdateText = (name: string, ctaUrl: string) => productUpdateText(name, ctaUrl, NOVEMBER);

/**
 * Plain-English causes for the probe's machine-readable error codes.
 *
 * An alert that says CONNECTION_REFUSED tells the owner what our code saw, not
 * what is wrong with their app. These say what is wrong with their app, since
 * that is the only reason the mail exists.
 */
const UPTIME_CAUSES: Record<string, string> = {
  TIMEOUT: 'It accepted the connection but did not finish responding in time.',
  DNS_FAILURE: 'Its domain no longer resolves, so nothing can find it.',
  CONNECTION_REFUSED: 'Nothing is listening at that address.',
  CONNECTION_RESET: 'The connection was opened and then dropped.',
  TLS_CERT_EXPIRED: 'Its HTTPS certificate has expired.',
  TLS_FAILURE: 'The HTTPS handshake failed.',
  CONNECTION_FAILED: 'The connection could not be established.',
  HTTP_502: 'The web server is running but cannot reach your app behind it.',
  HTTP_503: 'Your app reported itself unavailable.',
  HTTP_504: 'Your app took too long to answer the web server.',
};

function uptimeCause(detail: string) {
  if (UPTIME_CAUSES[detail]) return UPTIME_CAUSES[detail];
  if (detail.startsWith('HTTP_')) return `It answered with HTTP ${detail.slice(5)}.`;
  return 'It did not respond.';
}

const domainsButton = (): string => `
    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardLink('/dashboard/apps')}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Open the dashboard</a>
    </div>`;

export function getCertificateStuckTemplate(name: string, appName: string, domain: string, lastError: string | null) {
  return emailLayout(`
    <h1 class="title">${domain} still has no HTTPS</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      ${domain} has pointed at your server for over 30 minutes, but we have not been able to give it a certificate. Visitors will see a security warning until this is sorted.
    </p>

    ${alertMetadata([['App', appName], ['Domain', domain], ['Last error', lastError || 'None recorded']])}

    <p class="text" style="font-size: 13px;">
      We keep trying on our own. The Domains card in your app's Settings shows what is in the way. If it does not, reply to this email and we will look into it.
    </p>
    ${domainsButton()}
  `, `You are receiving this alert because app monitoring is enabled on your account. Manage your notification preferences in account settings.`);
}

/** To David only: renewal is Symplax's job, so this means Symplax needs to look. */
export function getCertificateExpiringTemplate(name: string, appName: string, domain: string, days: number, lastError: string | null) {
  return emailLayout(`
    <h1 class="title">The certificate for ${domain} expires in ${days} days</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      Symplax has been trying to renew this certificate every hour for over ten days, and it has not worked. The customer has not been told.
    </p>

    ${alertMetadata([['App', appName], ['Domain', domain], ['Days left', String(days)], ['Last error', lastError || 'None recorded']])}
  `, `Sent to Symplax operations only.`);
}

export function getPaymentAttemptFailedTemplate(a: { customer: string; money: string; what: string; provider: string; reason: string; ref: string }) {
  return emailLayout(`
    <h1 class="title">A ${a.money} ${a.what} failed</h1>
    <p class="text">
      The customer was not charged. If they do not retry soon, a short personal note usually brings them back.
    </p>

    ${alertMetadata([['Customer', a.customer], ['Amount', a.money], ['For', a.what], ['Provider', a.provider], ['Reason', a.reason], ['Reference', a.ref]])}
  `, `Sent to Symplax operations only.`);
}

export function getAppDownTemplate(name: string, appName: string, url: string, detail: string) {
  return emailLayout(`
    <h1 class="title">${appName} is not responding</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      We checked ${url} from outside your server three times over the last few minutes and it did not answer. ${uptimeCause(detail)}
    </p>

    ${alertMetadata([['App', appName], ['Address', url], ['Status', 'Not responding']])}

    <p class="text" style="font-size: 13px;">
      This check runs from our side, over the public internet, so it covers the whole path a visitor takes: DNS, HTTPS and your app. Your container can be running and healthy and this check can still fail, which usually means the problem is in front of your app rather than inside it.
    </p>

    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardLink('/dashboard/apps')}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Open the dashboard</a>
    </div>
  `, `You are receiving this alert because app monitoring is enabled on your account. Manage your notification preferences in account settings.`);
}

export function getAppRecoveredTemplate(name: string, appName: string, url: string, downSince: Date | null) {
  // Said in minutes and hours rather than as a timestamp, because the useful
  // question on recovery is how long it lasted, not when it started.
  let lasted = '';
  if (downSince) {
    const mins = Math.max(1, Math.round((Date.now() - downSince.getTime()) / 60000));
    lasted = mins < 60
      ? `It was unreachable for about ${mins} minute${mins === 1 ? '' : 's'}.`
      : `It was unreachable for about ${Math.round(mins / 60)} hour${Math.round(mins / 60) === 1 ? '' : 's'}.`;
  }
  return emailLayout(`
    <h1 class="title">${appName} is back up</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hello ${name},</p>
    <p class="text">
      ${url} is answering again. ${lasted}
    </p>

    ${alertMetadata([['App', appName], ['Address', url], ['Status', 'Responding']])}

    <div style="margin: 28px 0; text-align: center;">
      <a href="${dashboardLink('/dashboard/apps')}" class="button" style="background-color: #10b981; padding: 12px 28px; display: block; width: 100%; box-sizing: border-box;">Open the dashboard</a>
    </div>
  `, `You are receiving this alert because app monitoring is enabled on your account. Manage your notification preferences in account settings.`);
}

/** Sent 7 days before an API key expires, so a CI pipeline does not just start failing. */
export function getApiKeyExpiringTemplate(name: string, keyName: string, prefix: string, expiryDate: string, manageUrl: string) {
  const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  return emailLayout(`
    <h1 class="title" style="margin: 0 0 24px; font-size: 24px; line-height: 32px;">An API key expires soon</h1>
    <p class="text" style="font-weight: 600; color: #1e293b;">Hey ${escape(name)},</p>
    <p class="text">
      Your API key "${escape(keyName)}" stops working on ${escape(expiryDate)}. Anything using it, like a CI pipeline or a script, will start failing then.
    </p>

    ${alertMetadata([['Key', `${keyName} (${prefix}...)`], ['Expires', expiryDate]])}

    <p class="text" style="font-size: 13px;">To keep things running, create a new key and swap it in before then. Keys cannot be extended, so a leaked one never lives longer than intended.</p>

    <div style="margin: 24px 0 0; text-align: center;">
      <a href="${escape(manageUrl)}" class="button" style="padding: 14px 32px; display: block; width: 100%; box-sizing: border-box; font-size: 15px;">Manage API keys</a>
    </div>
  `, `You are receiving this because you created this API key on Symplax.`);
}
