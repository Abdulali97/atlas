import { createHash } from 'node:crypto';

/**
 * Deterministic duplicate-incident fingerprint.
 *
 * Policy (documented): two incidents are considered duplicates when they share
 * the same organization, site (or "no site"), severity, and normalized title.
 * Normalization: lowercase, strip punctuation, collapse whitespace, trim.
 *
 * On creation the service computes this key and, if an incident with the same
 * key exists and is still open (not closed), links the new incident to it via
 * `duplicate_of` and records a `duplicate_linked` timeline event. Both
 * incidents remain visible — the link is a flag, not an automatic close, so
 * operators decide what to do. The UNIQUE(org_id, dedupe_key) constraint
 * allows only ONE open-keyed row per fingerprint in practice because closed
 * duplicates get their key cleared? No — the constraint is on the column; to
 * keep the policy simple and race-free we store the key only while the
 * incident is not closed, and clear it on close (see incidents service).
 */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function dedupeFingerprint(input: {
  orgId: string;
  siteId: string | null;
  severity: string;
  title: string;
}): string {
  // NUL sentinel so a null site can never collide with a literal site id.
  const raw = [input.orgId, input.siteId ?? '\u0000none', input.severity, normalizeTitle(input.title)].join('|');
  return createHash('sha256').update(raw).digest('hex');
}