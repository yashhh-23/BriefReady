import { describe, expect, it } from 'vitest';
import {
  createDraftRepository,
  type DraftBackend,
  type DraftBackendWrite,
} from '../../../src/storage/draftRepository';
import { DRAFT_TTL_MS, type PersistedDraft } from '../../../src/storage/draftSchema';

interface FakeBackend extends DraftBackend {
  store: { value: unknown };
  log: string[];
  failNext: boolean;
}

/** One shared slot, so several repositories over it behave like several tabs. Each update is atomic and takes a tick. */
function fakeBackend(shared?: { value: unknown }, delay = 0): FakeBackend {
  const store = shared ?? { value: undefined };
  const backend: FakeBackend = {
    store,
    log: [],
    failNext: false,
    async update<T>(
      fn: (current: unknown) => { write?: DraftBackendWrite; result: T },
      opts: { create: boolean },
    ): Promise<T> {
      if (backend.failNext) {
        backend.failNext = false;
        throw new Error('quota');
      }
      backend.log.push(`start:${opts.create ? 'rw' : 'ro'}`);
      await new Promise((r) => setTimeout(r, delay));
      const out = fn(store.value);
      if (out.write?.op === 'put') store.value = out.write.value;
      if (out.write?.op === 'delete') store.value = undefined;
      backend.log.push(`end:${out.write?.op ?? 'none'}`);
      return out.result;
    },
  };
  return backend;
}

const draft = (text: string): PersistedDraft => ({ draftSource: text, profileId: 'website', analysis: null });
const options = { validation: () => ({ now: Date.now(), profileVersion: () => '1' }) };
const gen = (b: FakeBackend) => (b.store.value as { generation: number } | undefined)?.generation;

describe('draftRepository', () => {
  it('serializes writes so transactions never overlap', async () => {
    const b = fakeBackend(undefined, 5);
    const repo = createDraftRepository(b, options);
    await Promise.all([repo.save(draft('a')), repo.save(draft('b')), repo.save(draft('c'))]);
    expect(b.log).toEqual(['start:rw', 'end:put', 'start:rw', 'end:put', 'start:rw', 'end:put']);
    expect(gen(b)).toBe(3);
    expect((b.store.value as { draft: PersistedDraft }).draft.draftSource).toBe('c');
  });

  it('resolves a save only after the transaction completed', async () => {
    const b = fakeBackend(undefined, 10);
    const repo = createDraftRepository(b, options);
    let settled = false;
    const p = repo.save(draft('a')).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 2));
    expect(settled).toBe(false);
    expect(b.store.value).toBeUndefined();
    const result = await p;
    expect(result.kind).toBe('saved');
    expect(b.store.value).toBeDefined();
  });

  it('clear increments the generation so a queued older write cannot recreate the draft', async () => {
    const b = fakeBackend(undefined, 5);
    const repo = createDraftRepository(b, options);
    await repo.save(draft('first'));
    const inFlight = repo.save(draft('second'));
    const queued = repo.save(draft('third'));
    const cleared = repo.clear();
    const [, queuedResult] = await Promise.all([inFlight, queued, cleared]);
    expect(queuedResult.kind).toBe('skipped');
    expect(b.store.value).toBeUndefined();
    // New work after the clear starts a new draft at generation 1.
    await repo.save(draft('fresh'));
    expect(gen(b)).toBe(1);
  });

  it('a write that was running when clear was called is removed by the clear', async () => {
    const b = fakeBackend(undefined, 10);
    const repo = createDraftRepository(b, options);
    const running = repo.save(draft('running'));
    await new Promise((r) => setTimeout(r, 2));
    await repo.clear();
    await running;
    expect(b.store.value).toBeUndefined();
  });

  it('detects a newer generation from another tab and writes nothing until forced', async () => {
    const shared = { value: undefined as unknown };
    const a = createDraftRepository(fakeBackend(shared), options);
    const bTab = fakeBackend(shared);
    const b = createDraftRepository(bTab, options);
    expect((await a.save(draft('from A'))).kind).toBe('saved');
    // Tab B never saw A's record, so its first write must not replace it.
    const blocked = await b.save(draft('from B'));
    expect(blocked).toEqual({ kind: 'conflict', reason: 'newer', storedGeneration: 1 });
    expect((shared.value as { draft: PersistedDraft }).draft.draftSource).toBe('from A');
    const forced = await b.save(draft('from B'), { force: true });
    expect(forced.kind).toBe('saved');
    expect(gen(bTab)).toBe(2);
    // Now A is behind and is asked before replacing.
    expect((await a.save(draft('A again'))).kind).toBe('conflict');
  });

  it('opting in over an unrestored stored draft asks before replacing it (it may be another tab\'s live draft)', async () => {
    const shared = { value: undefined as unknown };
    const old = createDraftRepository(fakeBackend(shared), options);
    await old.save(draft('old 1'));
    await old.save(draft('old 2'));
    const fresh = createDraftRepository(fakeBackend(shared), options);
    const loaded = await fresh.load();
    if (loaded.kind !== 'found') throw new Error('expected a stored draft');
    // The repository cannot tell an ignored old draft from another tab's live one, so the first save asks.
    expect(await fresh.save(draft('new'))).toEqual({ kind: 'conflict', reason: 'newer', storedGeneration: 2 });
    expect((shared.value as { draft: PersistedDraft }).draft.draftSource).toBe('old 2');
    // Restoring adopts the header, after which saves continue without a prompt.
    fresh.adopt(loaded.header);
    expect(await fresh.save(draft('new'))).toMatchObject({ kind: 'saved', generation: 3 });
  });

  it('reports a conflict when another tab deleted the draft this tab was saving to', async () => {
    const shared = { value: undefined as unknown };
    const a = createDraftRepository(fakeBackend(shared), options);
    const other = createDraftRepository(fakeBackend(shared), options);
    await a.save(draft('x'));
    await other.clear();
    expect(await a.save(draft('y'))).toEqual({ kind: 'conflict', reason: 'deleted', storedGeneration: 0 });
    expect(shared.value).toBeUndefined();
  });

  it('adopting a loaded record lets this tab continue without a conflict', async () => {
    const shared = { value: undefined as unknown };
    await createDraftRepository(fakeBackend(shared), options).save(draft('old'));
    const tab = createDraftRepository(fakeBackend(shared), options);
    const loaded = await tab.load();
    if (loaded.kind !== 'found') throw new Error('expected found');
    tab.adopt(loaded.header);
    expect((await tab.save(draft('continued'))).kind).toBe('saved');
  });

  it('load purges corrupt and expired records and leaves valid ones', async () => {
    const shared = { value: { junk: true } as unknown };
    const b = fakeBackend(shared);
    const repo = createDraftRepository(b, options);
    expect(await repo.load()).toEqual({ kind: 'purged', reason: 'corrupt' });
    expect(shared.value).toBeUndefined();

    const writer = createDraftRepository(fakeBackend(shared), options);
    await writer.save(draft('keep me'));
    const later = createDraftRepository(b, {
      validation: () => ({ now: Date.now() + DRAFT_TTL_MS + 1, profileVersion: () => '1' }),
    });
    expect(await later.load()).toEqual({ kind: 'purged', reason: 'expired' });
    expect(shared.value).toBeUndefined();

    await createDraftRepository(fakeBackend(shared), options).save(draft('keep me'));
    expect((await repo.load()).kind).toBe('found');
    expect(shared.value).toBeDefined();
  });

  it('load on an empty store reports none and writes nothing', async () => {
    const b = fakeBackend();
    expect(await createDraftRepository(b, options).load()).toEqual({ kind: 'none' });
    expect(b.log).toEqual(['start:ro', 'end:none']);
  });

  it('a failed write rejects, leaves the store alone and the next save can succeed', async () => {
    const b = fakeBackend();
    const repo = createDraftRepository(b, options);
    b.failNext = true;
    await expect(repo.save(draft('a'))).rejects.toThrow();
    expect(b.store.value).toBeUndefined();
    expect((await repo.save(draft('a'))).kind).toBe('saved');
    expect(gen(b)).toBe(1);
  });

  it('a failed delete rejects so the caller can report it', async () => {
    const b = fakeBackend();
    const repo = createDraftRepository(b, options);
    await repo.save(draft('a'));
    b.failNext = true;
    await expect(repo.clear()).rejects.toThrow();
    expect(b.store.value).toBeDefined();
  });
});
