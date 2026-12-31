export interface ClipboardWriteResult {
  ok: boolean;
  errorCode?: 'EMPTY' | 'UNAVAILABLE' | 'DENIED';
  message?: string;
}

export interface ClipboardAdapter {
  writeText(text: string): Promise<ClipboardWriteResult>;
}

/**
 * Browser clipboard adapter that only writes on explicit user action.
 * Never throws; returns a structured failure so the UI can show selectable fallback text.
 */
export function createBrowserClipboardAdapter(): ClipboardAdapter {
  return {
    async writeText(text: string): Promise<ClipboardWriteResult> {
      if (text.length === 0) {
        return {
          ok: false,
          errorCode: 'EMPTY',
          message: 'Nothing to copy yet.',
        };
      }

      if (
        typeof navigator === 'undefined' ||
        !navigator.clipboard ||
        typeof navigator.clipboard.writeText !== 'function'
      ) {
        return {
          ok: false,
          errorCode: 'UNAVAILABLE',
          message: 'Clipboard access is unavailable in this browser. Use the manual copy box below.',
        };
      }

      try {
        await navigator.clipboard.writeText(text);
        return { ok: true };
      } catch {
        return {
          ok: false,
          errorCode: 'DENIED',
          message: 'Clipboard access was denied. Your draft is safe — copy the selected text below manually.',
        };
      }
    },
  };
}
