/**
 * Injectable clock. All time-dependent logic (sessions, SLA, jobs) reads time
 * through this interface so tests can advance time deterministically.
 */
export interface Clock {
  now(): number; // epoch milliseconds
}

export const systemClock: Clock = {
  now: () => Date.now(),
};

export class ManualClock implements Clock {
  private t: number;
  constructor(start: number = 1_700_000_000_000) {
    this.t = start;
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    if (ms < 0) throw new Error('cannot advance clock backwards');
    this.t += ms;
  }
  set(ms: number): void {
    this.t = ms;
  }
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function parseIso(s: string): number {
  return new Date(s).getTime();
}