// openssl as the external judge of certificate conformance (spec S3). All commands are run without a shell.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pemOf } from './der.mjs';

export function haveOpenssl() {
  const r = spawnSync('openssl', ['version'], { encoding: 'utf8' });
  return r.status === 0;
}

const run = (args, input) => spawnSync('openssl', args, { encoding: 'utf8', input });

/**
 * Judge one certificate DER with openssl: parse, text profile, `verify -CAfile self self`, `verify -attime` 5 years before and
 * after now, and the client and server purposes. Returns { problems: string[], text }.
 */
export function opensslJudge(der) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-judge-'));
  const problems = [];
  try {
    const file = path.join(dir, 'c.pem');
    fs.writeFileSync(file, pemOf('CERTIFICATE', der));
    const t = run(['x509', '-in', file, '-noout', '-text']);
    if (t.status !== 0) { problems.push(`openssl x509 failed: ${t.stderr}`); return { problems, text: '' }; }
    const text = t.stdout;
    if (!/CA:FALSE/.test(text)) problems.push('openssl: no CA:FALSE');
    if (!/TLS Web Server Authentication/.test(text) || !/TLS Web Client Authentication/.test(text)) problems.push('openssl: EKU is not serverAuth and clientAuth');
    if (/X509v3 Key Usage/.test(text)) problems.push('openssl: X509v3 Key Usage present');
    if (/IP Address:/.test(text)) problems.push('openssl: IP SAN present');
    if (!/DNS:[0-9a-f]{16}\.local/.test(text)) problems.push('openssl: SAN is not <16 hex>.local');
    if (!/Signature Algorithm: ecdsa-with-SHA256/.test(text)) problems.push('openssl: signature algorithm is not ecdsa-with-SHA256');
    if (!/Not Before: Jan\s+1 00:00:00 2000 GMT/.test(text)) problems.push('openssl: notBefore is not 2000-01-01');
    if (!/Not After\s*: Dec 31 23:59:59 9999 GMT/.test(text)) problems.push('openssl: notAfter is not 9999-12-31 23:59:59');
    const asn = run(['asn1parse', '-in', file]);
    if (asn.status !== 0) problems.push(`openssl asn1parse failed: ${asn.stderr}`);
    else if (/prim:\s+NULL/.test(asn.stdout)) problems.push('openssl asn1parse: a NULL parameter is present (the signature algorithm must omit its parameters)');
    if (/X509v3 Key Usage|:keyUsage|Key Usage/.test(asn.stdout.replace(/Extended Key Usage|extendedKeyUsage/g, ''))) problems.push('openssl asn1parse: Key Usage extension (OID 2.5.29.15) present');
    const v = run(['verify', '-CAfile', file, file]);
    if (v.status !== 0 || !/: OK/.test(v.stdout)) problems.push(`openssl verify failed: ${(v.stdout + v.stderr).trim()}`);
    const now = Math.floor(Date.now() / 1000);
    for (const [label, at] of [['-5y', now - 5 * 365 * 86400], ['+5y', now + 5 * 365 * 86400]]) {
      const a = run(['verify', '-attime', String(at), '-CAfile', file, file]);
      if (a.status !== 0 || !/: OK/.test(a.stdout)) problems.push(`openssl verify -attime ${label} failed: ${(a.stdout + a.stderr).trim()}`);
    }
    for (const purpose of ['sslclient', 'sslserver']) {
      const a = run(['verify', '-purpose', purpose, '-CAfile', file, file]);
      if (a.status !== 0 || !/: OK/.test(a.stdout)) problems.push(`openssl verify -purpose ${purpose} failed: ${(a.stdout + a.stderr).trim()}`);
    }
    return { problems, text };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Parse many certificates with ONE openssl process: counts the certificates `storeutl` finds in a bundle. */
export function opensslCountCerts(ders) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-bundle-'));
  try {
    const file = path.join(dir, 'bundle.pem');
    fs.writeFileSync(file, ders.map((d) => pemOf('CERTIFICATE', d)).join(''));
    const r = run(['storeutl', '-noout', '-certs', file]);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
