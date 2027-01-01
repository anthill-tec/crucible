// Nine hours of a busy CR's messages, as this board's CR-CRU-342 had: our
// orchestrator and three other projects, in bursts of quick exchanges (two
// seconds to a minute and a half apart) with quiet spells of ten to thirty
// minutes between; 95 messages over 8.9 hours, ten of them (the 5th, the
// 14th, … the 86th) sent by us to two projects at once: 105 message arrows.
//
// Pure data, the same on every run, shared by the unit suite of the arrows'
// joining and the browser's feature. Each message is given as a plan the
// suite maps onto its own parties.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

/** One message of the nine hours: when (ms after their start), who of the three other projects, and which way. */
export interface NineHoursMessage {
  id: number;
  at: number;
  /** The other project, 0, 1 or 2. */
  other: 0 | 1 | 2;
  /** Sent by us (else sent to us by `other`). */
  ours: boolean;
  /** For one sent by us to two projects at once: the second. */
  second?: 0 | 1 | 2;
}

/** The message arrows the nine hours give: one per message, two for each sent to two projects. */
export const NINE_HOURS_ARROWS = 105;

/** A fixed sequence of numbers in [0, 1), the same on every run. */
function sequence(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s / 2_147_483_648;
  };
}

export function nineHoursOfMessages(): NineHoursMessage[] {
  const next = sequence(342);
  const out: NineHoursMessage[] = [];
  let at = 0;
  for (let i = 0; i < 95; i++) {
    at += next() < 0.2 ? Math.floor(10 * MINUTE + next() * 20 * MINUTE) : Math.floor(2 * SECOND + next() * 90 * SECOND);
    const other = Math.floor(next() * 3) as 0 | 1 | 2;
    if (i % 9 === 4 && i < 90) out.push({ id: i + 1, at, other, ours: true, second: ((other + 1) % 3) as 0 | 1 | 2 });
    else out.push({ id: i + 1, at, other, ours: next() < 0.5 });
  }
  return out;
}
