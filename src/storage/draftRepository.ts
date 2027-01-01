import {
  buildRecord,
  readRecordHeader,
  validateRecord,
  type PersistedDraft,
  type ValidationContext,
  type ValidationResult,
} from './draftSchema';

/**
 * One stored value under one key: the single active draft of this browser profile.
 * `update` runs `fn` against the current value inside one transaction and resolves only after
 * that transaction has completed, so callers can trust "resolved" to mean "stored".
 */
export interface DraftBackendWrite {
  op: 'put' | 'delete';
  value?: unknown;
}

export interface DraftBackend {
  update<T>(
    fn: (current: unknown) => { write?: DraftBackendWrite; result: T },
    opts: { create: boolean },
  ): Promise<T>;
}

export type SaveResult =
  | { kind: 'saved'; generation: number; savedAt: number }
  /** Another tab stored a newer generation, or the stored draft was deleted elsewhere. Nothing was written. */
  | { kind: 'conflict'; reason: 'newer' | 'deleted'; storedGeneration: number }
  /** A clear happened after this write was queued. Nothing was written. */
  | { kind: 'skipped' };

export type LoadResult =
  | { kind: 'none' }
  | { kind: 'found'; validation: Extract<ValidationResult, { status: 'valid' | 'profile_version_mismatch' }>; header: { draftId: string; generation: number } }
  /** An expired or corrupt record was found and removed. */
  | { kind: 'purged'; reason: 'expired' | 'corrupt' };

export interface DraftRepository {
  /** Reads, validates and purges. Never creates the database. */
  load(): Promise<LoadResult>;
  /** Serialized, generation-checked write. */
  save(draft: PersistedDraft, opts?: { force?: boolean }): Promise<SaveResult>;
  /** Deletes the record. Writes queued before this call can no longer recreate it. */
  clear(): Promise<void>;
  /** Continue from a record that was loaded or restored in this tab. */
  adopt(header: { draftId: string; generation: number }): void;
  /** Forget what this tab knew (used after the user starts fresh). */
  forget(): void;
}

export interface RepositoryOptions {
  validation: () => ValidationContext;
  newId?: () => string;
}

function defaultId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createDraftRepository(backend: DraftBackend, options: RepositoryOptions): DraftRepository {
  const newId = options.newId ?? defaultId;
  // Everything below is touched only from queued operations or synchronous setters.
  let queue: Promise<unknown> = Promise.resolve();
  /** Bumped by clear(). A queued write that captured an older value never runs. */
  let epoch = 0;
  let knownGeneration = 0;
  let draftId: string | null = null;

  function enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = queue.then(op, op);
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    load() {
      return enqueue(async (): Promise<LoadResult> => {
        const ctx = options.validation();
        const outcome = await backend.update(
          (current) => {
            if (current === undefined) return { result: { kind: 'none' } as LoadResult };
            const validation = validateRecord(current, ctx);
            if (validation.status === 'expired' || validation.status === 'corrupt') {
              return { write: { op: 'delete' }, result: { kind: 'purged', reason: validation.status } as LoadResult };
            }
            const header = readRecordHeader(current);
            if (!header) return { write: { op: 'delete' }, result: { kind: 'purged', reason: 'corrupt' } as LoadResult };
            return { result: { kind: 'found', validation, header } as LoadResult };
          },
          { create: false },
        );
        return outcome;
      });
    },

    save(draft, opts) {
      const myEpoch = epoch;
      const force = opts?.force === true;
      return enqueue(async (): Promise<SaveResult> => {
        if (myEpoch !== epoch) return { kind: 'skipped' };
        const id = draftId ?? (draftId = newId());
        const savedAt = Date.now();
        const outcome = await backend.update<SaveResult>(
          (current) => {
            const header = current === undefined ? null : readRecordHeader(current);
            if (!force) {
              if (current === undefined && knownGeneration > 0) {
                return { result: { kind: 'conflict', reason: 'deleted', storedGeneration: 0 } };
              }
              if (header && header.generation > knownGeneration) {
                return { result: { kind: 'conflict', reason: 'newer', storedGeneration: header.generation } };
              }
            }
            const base = Math.max(header?.generation ?? 0, knownGeneration);
            const generation = base + 1;
            return {
              write: { op: 'put', value: buildRecord(draft, { draftId: id, generation, savedAt }) },
              result: { kind: 'saved', generation, savedAt },
            };
          },
          { create: true },
        );
        // Only reached when the transaction completed. A clear queued behind this write deletes it next.
        if (outcome.kind === 'saved' && myEpoch === epoch) knownGeneration = outcome.generation;
        return outcome;
      });
    },

    clear() {
      epoch += 1;
      knownGeneration = 0;
      draftId = null;
      return enqueue(async () => {
        await backend.update(() => ({ write: { op: 'delete' }, result: undefined }), { create: false });
      });
    },

    adopt(header) {
      draftId = header.draftId;
      knownGeneration = header.generation;
    },

    forget() {
      draftId = null;
      knownGeneration = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Browser backend

const DB_NAME = 'briefready-drafts';
const STORE = 'drafts';
const KEY = 'active';

function openDb(create: boolean): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    let missing = false;
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch (e) {
      reject(e instanceof Error ? e : new Error('IndexedDB open failed'));
      return;
    }
    request.onupgradeneeded = () => {
      if (!create) {
        // Reads must not create the database for someone who never opted in.
        missing = true;
        request.transaction?.abort();
        return;
      }
      request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      if (missing) resolve(null);
      else reject(request.error ?? new Error('IndexedDB open failed'));
    };
    request.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
}

export function createIndexedDbBackend(): DraftBackend {
  return {
    async update<T>(
      fn: (current: unknown) => { write?: DraftBackendWrite; result: T },
      opts: { create: boolean },
    ): Promise<T> {
      const db = await openDb(opts.create);
      if (db === null) return fn(undefined).result;
      try {
        return await new Promise<T>((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite');
          const store = tx.objectStore(STORE);
          let result: T;
          tx.oncomplete = () => resolve(result);
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
          const get = store.get(KEY);
          get.onsuccess = () => {
            try {
              const out = fn(get.result);
              result = out.result;
              if (out.write?.op === 'put') store.put(out.write.value, KEY);
              else if (out.write?.op === 'delete') store.delete(KEY);
            } catch (e) {
              tx.abort();
              reject(e instanceof Error ? e : new Error('Draft update failed'));
            }
          };
        });
      } finally {
        db.close();
      }
    },
  };
}
