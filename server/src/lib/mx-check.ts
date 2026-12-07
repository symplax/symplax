import dns from 'dns/promises';

export async function domainHasMx(email: string, timeoutMs = 3000): Promise<boolean> {
  try {
    const domain = email.split('@')[1];
    if (!domain) return false;

    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), timeoutMs)
      ),
    ]);

    return Array.isArray(records) && records.length > 0;
  } catch (err: any) {
    // DNS timeout or NXDOMAIN - allow through on timeout, reject on no-records
    if (err.message === 'timeout') return true;
    if (err.code === 'ENODATA' || err.code === 'ENOTFOUND') return false;
    return true; // unknown error - allow through
  }
}
