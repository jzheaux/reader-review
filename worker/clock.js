/** The writer's clock. A Worker's own is UTC, and `open-until` and `live-until` are read by the writer's. */

import { ZONE } from 'review:told';

const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });

/** Now, as a time that reads in UTC as it does on the writer's clock. */
export function now() {
  const p = Object.fromEntries(CLOCK.formatToParts(new Date()).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** A time, by the writer's clock: `Dec 20, 1:05 PM`. */
export const timeOf = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ms);

/** A date as front matter writes it, `2027-01-24` or `2027-01-24 18:00`, as it's said: `Jan 24`, `Jan 24, 6:00 PM`. */
export function dateOf(written) {
  const [, y, mo, d, h, mi] = /^["']?(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(written);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(h && { hour: 'numeric', minute: '2-digit' }) }).format(Date.UTC(y, mo - 1, d, h ?? 0, mi ?? 0));
}
