import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, redact, plausibleEmail, safeEqual } from '../../src/security.ts';
import { dedupeFingerprint, normalizeTitle } from '../../src/services/dedupe.ts';
import { backoffMs } from '../../src/jobs/queue.ts';
import { computeHealth } from '../../src/routes/helpers.ts';
import { toCsv } from '../../src/routes/audit.ts';

describe('password hashing (scrypt)', () => {
  it('hashes and verifies', async () => {
    const hash = await hashPassword('CorrectHorse9Battery');
    expect(hash.startsWith('scrypt$32768$8$1$')).toBe(true);
    expect(await verifyPassword('CorrectHorse9Battery', hash)).toBe(true);
  });

  it('rejects wrong password', async () => {
    const hash = await hashPassword('CorrectHorse9Battery');
    expect(await verifyPassword('correcthorse9battery', hash)).toBe(false);
    expect(await verifyPassword('WrongPassword123', hash)).toBe(false);
  });

  it('salts: two hashes of the same password differ', async () => {
    const a = await hashPassword('SamePassword1');
    const b = await hashPassword('SamePassword1');
    expect(a).not.toBe(b);
  });

  it('rejects malformed stored hashes', async () => {
    expect(await verifyPassword('x', 'notahash')).toBe(false);
    expect(await verifyPassword('x', 'bcrypt$1$2$3')).toBe(false);
    expect(await verifyPassword('x', '')).toBe(false);
  });

  it('hash never contains the plaintext password', async () => {
    const hash = await hashPassword('SuperSecret123');
    expect(hash).not.toContain('SuperSecret123');
  });
});

describe('redaction', () => {
  it('redacts sensitive keys recursively', () => {
    const out = redact({
      user: 'alice',
      password: 'hunter2',
      nested: { api_key: 'sk-123', keep: 'ok', session_id: 'abc' },
      list: [{ token: 'tok' }, { fine: 1 }],
    });
    expect(out).toEqual({
      user: 'alice',
      password: '[redacted]',
      nested: { api_key: '[redacted]', keep: 'ok', session_id: '[redacted]' },
      list: [{ token: '[redacted]' }, { fine: 1 }],
    });
  });

  it('passes primitives through', () => {
    expect(redact(42)).toBe(42);
    expect(redact(null)).toBeNull();
    expect(redact('s')).toBe('s');
  });
});

describe('misc security helpers', () => {
  it('plausibleEmail bounds input and shape', () => {
    expect(plausibleEmail('a@b.co')).toBe(true);
    expect(plausibleEmail('not-an-email')).toBe(false);
    expect(plausibleEmail('x'.repeat(300) + '@b.co')).toBe(false);
  });

  it('safeEqual compares in constant-time wrapper', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'ab')).toBe(false);
  });
});

describe('dedupe fingerprint', () => {
  it('is deterministic and case/punctuation insensitive in title', () => {
    const a = dedupeFingerprint({ orgId: 'o1', siteId: 's1', severity: 'sev2', title: 'Generator Failure!' });
    const b = dedupeFingerprint({ orgId: 'o1', siteId: 's1', severity: 'sev2', title: 'generator failure' });
    expect(a).toBe(b);
  });

  it('differs by org, site, severity, or title', () => {
    const base = { orgId: 'o1', siteId: 's1', severity: 'sev2', title: 'Generator Failure' };
    const a = dedupeFingerprint(base);
    expect(dedupeFingerprint({ ...base, orgId: 'o2' })).not.toBe(a);
    expect(dedupeFingerprint({ ...base, siteId: 's2' })).not.toBe(a);
    expect(dedupeFingerprint({ ...base, severity: 'sev1' })).not.toBe(a);
    expect(dedupeFingerprint({ ...base, title: 'UPS Failure' })).not.toBe(a);
  });

  it('null site is distinct from any site id', () => {
    const a = dedupeFingerprint({ orgId: 'o1', siteId: null, severity: 'sev2', title: 'x y' });
    const b = dedupeFingerprint({ orgId: 'o1', siteId: 'none', severity: 'sev2', title: 'x y' });
    expect(a).not.toBe(b);
  });

  it('normalizeTitle collapses whitespace and strips punctuation', () => {
    expect(normalizeTitle('  Pump--7  FAILURE!! ')).toBe('pump 7 failure');
  });
});

describe('job backoff', () => {
  it('grows exponentially and caps', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(3)).toBe(120_000);
    expect(backoffMs(20)).toBe(30 * 60_000); // capped
  });
});

describe('asset health', () => {
  it('operational healthy asset is 100', () => {
    expect(computeHealth('operational', [])).toBe(100);
  });
  it('open sev1 knocks 25 points', () => {
    expect(computeHealth('operational', [{ severity: 'sev1' }])).toBe(75);
  });
  it('penalties cap at 60', () => {
    const many = Array.from({ length: 10 }, () => ({ severity: 'sev1' as const }));
    expect(computeHealth('operational', many)).toBe(40);
  });
  it('down asset with sev1 floors at 0', () => {
    const many = Array.from({ length: 5 }, () => ({ severity: 'sev1' as const }));
    expect(computeHealth('down', many)).toBe(0);
  });
});

describe('CSV export', () => {
  it('escapes commas, quotes and newlines', () => {
    const csv = toCsv(
      [{ a: 'x,y', b: 'he said "hi"', c: 'line\nbreak', d: null }],
      ['a', 'b', 'c', 'd'],
    );
    expect(csv).toContain('"x,y"');
    expect(csv).toContain('"he said ""hi"""');
    expect(csv).toContain('"line\nbreak"');
    expect(csv.startsWith('a,b,c,d\n')).toBe(true);
  });
});