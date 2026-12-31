export interface Interval {
  start: number;
  end: number;
}

/**
 * Half-open intervals kept as a sorted union, so "does [start, end) overlap anything added so far" is a binary
 * search instead of a scan. Adding in increasing order (the common case for regex matches) is an append.
 */
export class IntervalSet {
  private starts: number[] = [];
  private ends: number[] = [];

  static from(items: Iterable<Interval>): IntervalSet {
    const set = new IntervalSet();
    for (const it of items) set.add(it.start, it.end);
    return set;
  }

  get size(): number {
    return this.starts.length;
  }

  /** Index of the last stored interval whose start is < `limit`, or -1. */
  private lastStartBefore(limit: number): number {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.starts[mid]! < limit) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  overlaps(start: number, end: number): boolean {
    const i = this.lastStartBefore(end);
    return i >= 0 && this.ends[i]! > start;
  }

  add(start: number, end: number): void {
    const n = this.starts.length;
    if (n === 0 || start > this.ends[n - 1]!) {
      this.starts.push(start);
      this.ends.push(end);
      return;
    }
    // First stored interval that could touch the new one (its end >= start); ends are sorted because the union is disjoint.
    let first = this.lastStartBefore(start) + 1;
    if (first > 0 && this.ends[first - 1]! >= start) first -= 1;
    let last = first;
    let s = start;
    let e = end;
    while (last < n && this.starts[last]! <= e) {
      s = Math.min(s, this.starts[last]!);
      e = Math.max(e, this.ends[last]!);
      last++;
    }
    this.starts.splice(first, last - first, s);
    this.ends.splice(first, last - first, e);
  }
}
