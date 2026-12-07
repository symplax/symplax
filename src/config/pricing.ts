export const PRICING = {
  USD: {
    symbol: '$',
    free: {
      monthly: 0,
      description: 'Free forever. No sleeping servers. No expiring credits. No surprises.',
    },
    pro: {
      monthly: 4.5,
      annual: 43.2,
      annualMonthly: 3.6,
      description: 'For freelancers and developers managing multiple client projects.',
    },
    team: {
      monthly: 11,
      annual: 105.6,
      annualMonthly: 8.8,
      description: 'For startups and teams that need collaboration and full control.',
    },
  },
  NGN: {
    symbol: '₦',
    free: {
      monthly: 0,
      description: 'Free forever. No sleeping servers. No expiring credits. No surprises.',
    },
    pro: {
      monthly: 6000,
      annual: null,
      annualMonthly: null,
      description: 'For freelancers and developers managing multiple client projects.',
    },
    team: {
      monthly: 15000,
      annual: null,
      annualMonthly: null,
      description: 'For startups and teams that need collaboration and full control.',
    },
  },
};

export const PLAN_FEATURES = {
  FREE: [
    '1 VPS connection',
    'Unlimited apps',
    '15 deploys per day',
    '2 databases',
    'Custom domain & free SSL',
    'symplax.app subdomain',
    'Live log streaming',
    'Auto-deploy on git push',
    'Community support',
  ],
  PRO: [
    '5 VPS connections',
    'Unlimited apps & deploys',
    '5 databases',
    'Automated backups',
    'Scheduled jobs',
    'Post-deploy commands',
    'AI failure analysis',
    'Email support',
  ],
  TEAM: [
    'Unlimited VPS connections',
    'Unlimited databases',
    'Everything in Pro',
    'Unlimited team members',
    'Role-based access control (RBAC)',
    'Audit logs',
    'Priority support',
  ],
};
