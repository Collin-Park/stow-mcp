// Independent DER reader, certificate profile checker (spec 2.2, S3, S14, S114) and a REFERENCE certificate writer.
// The writer exists for four jobs: self-test of the checker (good and mutated certificates), the attacker certificate
// of the two-anchor test, the certificates of the phone double (real TLS tests), and the trial of the checker itself.
// Nothing here imports src/.
import crypto from 'node:crypto';

// ---------- reader ----------
export function readTlv(buf, off) {
  if (off + 2 > buf.length) throw new Error('der: truncated header');
  const tag = buf[off];
  let len = buf[off + 1];
  let hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 3) throw new Error('der: bad length form');
    if (off + 2 + n > buf.length) throw new Error('der: truncated length');
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | buf[off + 2 + i];
    if (len < 128) throw new Error('der: non-minimal length');
    if (n > 1 && buf[off + 2] === 0) throw new Error('der: non-minimal length (leading zero)');
    hdr += n;
  }
  const start = off + hdr;
  const end = start + len;
  if (end > buf.length) throw new Error('der: truncated value');
  return { tag, hdr, len, start, end, raw: buf.subarray(off, end), value: buf.subarray(start, end) };
}

export function children(tlv) {
  const out = [];
  let o = 0;
  while (o < tlv.value.length) {
    const c = readTlv(tlv.value, o);
    out.push(c);
    o = c.end - 0; // positions inside tlv.value are relative to tlv.value
    o = c.end;
  }
  return out;
}

export function oidString(valueBytes) {
  const parts = [];
  const first = valueBytes[0];
  parts.push(Math.floor(first / 40), first % 40);
  let acc = 0;
  for (let i = 1; i < valueBytes.length; i++) {
    acc = acc * 128 + (valueBytes[i] & 0x7f);
    if (!(valueBytes[i] & 0x80)) { parts.push(acc); acc = 0; }
  }
  return parts.join('.');
}

export const OID = Object.freeze({
  cn: '2.5.4.3', bc: '2.5.29.19', eku: '2.5.29.37', san: '2.5.29.17', ku: '2.5.29.15',
  serverAuth: '1.3.6.1.5.5.7.3.1', clientAuth: '1.3.6.1.5.5.7.3.2', ecdsaSha256: '1.2.840.10045.4.3.2',
  ecPublicKey: '1.2.840.10045.2.1', p256: '1.2.840.10045.3.1.7',
});

const SIG_ALG_NO_PARAMS = Buffer.from('300a06082a8648ce3d040302', 'hex');
const SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const KU_NEEDLE = Buffer.from('0603551d0f', 'hex');

/** Strict reading of a certificate; returns { fields, problems } where problems is a list of strings (empty = conforms). */
export function checkProfile(der, expect = {}) {
  const problems = [];
  const bad = (m) => problems.push(m);
  const f = {};
  try {
    const top = readTlv(der, 0);
    if (top.tag !== 0x30) bad('outer tag is not SEQUENCE');
    if (top.end !== der.length) bad('trailing bytes after the certificate');
    const [tbs, sigAlgOuter, sigVal] = children(top);
    if (!tbs || !sigAlgOuter || !sigVal) { bad('certificate does not have three parts'); return { fields: f, problems }; }
    f.tbsRaw = tbs.raw; f.sigAlgOuter = sigAlgOuter.raw; f.sigValue = sigVal.value;
    const t = children(tbs);
    let i = 0;
    const ver = t[i];
    if (ver.tag !== 0xa0) bad('version is not [0] EXPLICIT'); else {
      const v = readTlv(ver.value, 0);
      f.version = v.value[0];
      if (v.tag !== 0x02 || v.len !== 1 || v.value[0] !== 2) bad('version is not v3');
    }
    i++;
    const serial = t[i++];
    f.serial = serial.value;
    if (serial.tag !== 0x02) bad('serial is not INTEGER');
    else {
      if (serial.len !== 16) bad(`serial has ${serial.len} bytes, not 16`);
      if (serial.value[0] === 0x00) bad('serial first byte is 0x00 (non-minimal INTEGER)');
      if (serial.value[0] > 0x7f) bad('serial is negative');
      if (serial.value[0] === 0x00 || serial.value[0] > 0x7f) { /* already reported */ }
    }
    const sigAlgInner = t[i++];
    f.sigAlgInner = sigAlgInner.raw;
    if (!sigAlgInner.raw.equals(SIG_ALG_NO_PARAMS)) bad('inner signature algorithm is not ecdsa-with-SHA256 without parameters');
    if (!sigAlgOuter.raw.equals(SIG_ALG_NO_PARAMS)) bad('outer signature algorithm is not ecdsa-with-SHA256 without parameters');
    const issuer = t[i++];
    const validity = t[i++];
    const subject = t[i++];
    const spki = t[i++];
    const cnOf = (name, label) => {
      const rdns = children(name);
      if (rdns.length !== 1) { bad(`${label} has ${rdns.length} RDNs`); return null; }
      const atvs = children(rdns[0]);
      if (rdns[0].tag !== 0x31 || atvs.length !== 1) { bad(`${label} RDN is not a single-valued SET`); return null; }
      const [oid, val] = children(atvs[0]);
      if (oidString(oid.value) !== OID.cn) bad(`${label} attribute is not CN`);
      if (val.tag !== 0x0c && val.tag !== 0x13) bad(`${label} CN string type 0x${val.tag.toString(16)}`);
      return val.value.toString('utf8');
    };
    f.issuerCN = cnOf(issuer, 'issuer');
    f.subjectCN = cnOf(subject, 'subject');
    if (!issuer.raw.equals(subject.raw)) bad('issuer differs from subject');
    if (f.subjectCN !== null && !/^[0-9a-f]{16}$/.test(f.subjectCN)) bad(`CN "${f.subjectCN}" is not 16 lower-case hex characters`);
    if (expect.commonName !== undefined && f.subjectCN !== expect.commonName) bad('CN differs from the reported commonName');
    const [nb, na] = children(validity);
    f.notBefore = `${nb.tag.toString(16)}:${nb.value.toString('latin1')}`;
    f.notAfter = `${na.tag.toString(16)}:${na.value.toString('latin1')}`;
    if (f.notBefore !== '17:000101000000Z') bad(`notBefore is ${f.notBefore}`);
    if (f.notAfter !== '18:99991231235959Z') bad(`notAfter is ${f.notAfter}`);
    f.spki = spki.raw;
    if (spki.raw.length !== SPKI_PREFIX.length + 65 || !spki.raw.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX) || spki.raw[SPKI_PREFIX.length] !== 0x04) {
      bad('subjectPublicKeyInfo is not an uncompressed P-256 id-ecPublicKey key');
    }
    const extWrap = t[i++];
    f.exts = [];
    if (!extWrap || extWrap.tag !== 0xa3) bad('extensions [3] missing');
    else {
      const seq = readTlv(extWrap.value, 0);
      for (const e of children(seq)) {
        const parts = children(e);
        const oid = oidString(parts[0].value);
        let critical = false;
        let k = 1;
        if (parts[k].tag === 0x01) { critical = parts[k].value[0] === 0xff; if (parts[k].value[0] !== 0xff && parts[k].value[0] !== 0x00) bad('BOOLEAN is not DER'); k++; }
        const val = parts[k];
        if (val.tag !== 0x04) bad('extension value is not an OCTET STRING');
        f.exts.push({ oid, critical, value: val.value });
      }
    }
    if (i !== t.length) bad('TBSCertificate has more parts than expected');
    const oids = f.exts.map((e) => e.oid);
    if (new Set(oids).size !== oids.length) bad('duplicate extension');
    if (oids.includes(OID.ku)) bad('Key Usage extension (2.5.29.15) present');
    const bc = f.exts.find((e) => e.oid === OID.bc);
    if (!bc) bad('BasicConstraints missing'); else {
      if (!bc.critical) bad('BasicConstraints is not critical');
      const seq = readTlv(bc.value, 0);
      const kids = children(seq);
      if (kids.length > 0 && !(kids[0].tag === 0x01 && kids[0].value[0] === 0x00)) bad('BasicConstraints is not CA:FALSE');
      if (kids.length > 1) bad('BasicConstraints has a pathLen');
    }
    const eku = f.exts.find((e) => e.oid === OID.eku);
    if (!eku) bad('ExtKeyUsage missing'); else {
      const purposes = children(readTlv(eku.value, 0)).map((c) => oidString(c.value)).sort();
      if (purposes.join(',') !== [OID.serverAuth, OID.clientAuth].sort().join(',')) bad(`EKU is ${purposes.join(',')}`);
    }
    const san = f.exts.find((e) => e.oid === OID.san);
    if (!san) bad('SubjectAltName missing'); else {
      const names = children(readTlv(san.value, 0));
      if (names.length !== 1) bad(`SAN has ${names.length} names`);
      else if (names[0].tag !== 0x82) bad(`SAN name type 0x${names[0].tag.toString(16)} is not dNSName (an IP SAN is [7])`);
      else if (names[0].value.toString('latin1') !== `${f.subjectCN}.local`) bad(`SAN is ${names[0].value.toString('latin1')}`);
    }
  } catch (e) {
    bad(`unparsable: ${e.message}`);
  }
  if (der.includes(KU_NEEDLE)) bad('bytes 06 03 55 1d 0f appear in the DER (S114)');
  return { fields: f, problems };
}

// ---------- reference writer ----------
const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

const lenBytes = (n) => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
export const tlv = (tag, ...parts) => { const v = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), lenBytes(v.length), v]); };
const oidBytes = (s) => {
  const p = s.split('.').map(Number);
  const out = [p[0] * 40 + p[1]];
  for (const x of p.slice(2)) {
    const t = [x & 0x7f];
    let y = x >> 7;
    while (y) { t.unshift((y & 0x7f) | 0x80); y >>= 7; }
    out.push(...t);
  }
  return tlv(0x06, Buffer.from(out));
};

export function keyFromSeed(seed32) {
  const d = (BigInt('0x' + Buffer.from(seed32).toString('hex')) % (P256_N - 1n)) + 1n;
  const dBuf = Buffer.from(d.toString(16).padStart(64, '0'), 'hex');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(dBuf);
  const pub = ecdh.getPublicKey(); // 65 bytes uncompressed
  const jwk = { kty: 'EC', crv: 'P-256', d: dBuf.toString('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
  const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  return { d, dBuf, pub, key };
}

export function pemOf(label, der) {
  const b = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
  return `-----BEGIN ${label}-----\n${b}\n-----END ${label}-----\n`;
}

/**
 * Reference certificate. `o`: { seed (32 bytes), serial (16 bytes), cn (string), and mutation switches:
 * keyUsage, sigParams, serialPad00, ipSan, caTrue, noEku, notAfter, bcNotCritical, extraSan }.
 * Returns { der, pem, keyPem, fp, cn, key, pub, tbs }.
 */
export function makeRefCert(o) {
  const { dBuf, pub, key } = keyFromSeed(o.seed);
  const cn = o.cn;
  const serialBytes = Buffer.from(o.serial);
  const serialTlv = o.serialPad00 ? tlv(0x02, Buffer.from([0]), serialBytes) : tlv(0x02, serialBytes);
  const sigAlg = o.sigParams ? Buffer.from('300c06082a8648ce3d0403020500', 'hex') : SIG_ALG_NO_PARAMS;
  const name = tlv(0x30, tlv(0x31, tlv(0x30, oidBytes(OID.cn), tlv(0x0c, Buffer.from(cn)))));
  const validity = tlv(0x30, tlv(0x17, Buffer.from('000101000000Z')), tlv(0x18, Buffer.from(o.notAfter ?? '99991231235959Z')));
  const spki = Buffer.concat([SPKI_PREFIX, pub]);
  const bcVal = o.caTrue ? tlv(0x30, tlv(0x01, Buffer.from([0xff]))) : tlv(0x30);
  const exts = [];
  exts.push(tlv(0x30, oidBytes(OID.bc), ...(o.bcNotCritical ? [] : [tlv(0x01, Buffer.from([0xff]))]), tlv(0x04, bcVal)));
  if (!o.noEku) exts.push(tlv(0x30, oidBytes(OID.eku), tlv(0x04, tlv(0x30, oidBytes(OID.serverAuth), oidBytes(OID.clientAuth)))));
  const sanNames = [tlv(0x82, Buffer.from(`${cn}.local`))];
  if (o.ipSan) sanNames.push(tlv(0x87, Buffer.from([127, 0, 0, 1])));
  exts.push(tlv(0x30, oidBytes(OID.san), tlv(0x04, tlv(0x30, ...sanNames))));
  if (o.keyUsage) exts.push(tlv(0x30, oidBytes(OID.ku), tlv(0x01, Buffer.from([0xff])), tlv(0x04, tlv(0x03, Buffer.from([0x07, 0x80])))));
  const tbs = tlv(0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), serialTlv, sigAlg, name, validity, name, spki,
    tlv(0xa3, tlv(0x30, ...exts)));
  const sig = crypto.sign('sha256', tbs, { key, dsaEncoding: 'der' });
  const der = tlv(0x30, tbs, sigAlg, tlv(0x03, Buffer.from([0]), sig));
  const keyPem = key.export({ type: 'pkcs8', format: 'pem' });
  return { der, pem: pemOf('CERTIFICATE', der), keyPem, fp: crypto.createHash('sha256').update(der).digest(), cn, key, pub, tbs, dBuf };
}

/** A conforming reference identity drawn from a PRNG-like `bytes(n)` function. */
export function refIdentity(bytes) {
  const seed = bytes(32);
  const serial = Buffer.from(bytes(16));
  serial[0] = 1 + (serial[0] % 127);
  const cn = Buffer.from(bytes(8)).toString('hex');
  return makeRefCert({ seed, serial, cn });
}
