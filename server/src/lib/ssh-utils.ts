import * as crypto from 'crypto';
import * as ssh2 from 'ssh2';

/* * * Generates an RSA SSH key pair. * Returns publicKey in OpenSSH format (for authorized_keys) and privateKey in PEM format (for ssh2 Client processing). */
export const generateSshKeyPair = (): { publicKey: string; privateKey: string } => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  } as any);

  // Use ssh2 to guarantee perfect OpenSSH format string
  const k = ssh2.utils.parseKey(privateKey);
  const buff = (k as any).getPublicSSH();
  const sshPublicKey = `ssh-rsa ${buff.toString('base64')} symplax-managed`;

  return { publicKey: sshPublicKey, privateKey };
};
