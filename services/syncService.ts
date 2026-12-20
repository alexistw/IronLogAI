// Uploads the training log and body profile to the worker after every change,
// so the read-only Muse API (server/src/museApi.ts) always has current data.
//
// The upload is the whole log each time, not a diff: it is small (well under
// a megabyte for years of training), idempotent, and a failed or out-of-order
// request can never leave the server with half an edit.
//
// A change is first recorded as a "dirty" flag in localStorage, so an edit
// made offline, or in the second before the app is closed, is uploaded the
// next time the app starts or comes back online.
import { getExercises, getUserProfile, onTrainingDataChanged } from './storageService';

const PROXY_URL = process.env.AI_PROXY_URL;
const SYNC_KEY = process.env.IRONLOG_SYNC_KEY;

const DIRTY_KEY = 'ironlog_sync_dirty';
const LAST_SYNC_KEY = 'ironlog_sync_last_success';

// Coalesces a burst of writes (a multi-row save writes once per row) into one upload.
const DEBOUNCE_MS = 1500;
const REQUEST_TIMEOUT_MS = 20_000;
const RETRY_DELAY_MS = 30_000;

export const isCloudSyncConfigured = (): boolean => Boolean(PROXY_URL && SYNC_KEY);

export const getLastCloudSync = (): string | null => localStorage.getItem(LAST_SYNC_KEY);

let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight = false;
// Bumped on every change; an upload only clears the dirty flag if no change
// arrived while it was running.
let generation = 0;

const schedule = (delayMs = DEBOUNCE_MS) => {
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    void push();
  }, delayMs);
};

const push = async (): Promise<void> => {
  if (inFlight) {
    schedule();
    return;
  }
  if (!localStorage.getItem(DIRTY_KEY)) return;

  inFlight = true;
  const startedAt = generation;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${PROXY_URL!.replace(/\/$/, '')}/v1/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sync-key': SYNC_KEY! },
      body: JSON.stringify({
        exercises: getExercises(),
        userProfile: getUserProfile(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`sync failed [${response.status}] ${detail.slice(0, 200)}`);
    }

    localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
    if (generation === startedAt) {
      localStorage.removeItem(DIRTY_KEY);
    } else {
      schedule();
    }
  } catch (error) {
    // Plain string: Capacitor's console bridge logs an Error object as `{}`.
    console.warn(`[sync] ${error instanceof Error ? error.message : String(error)}`);
    schedule(RETRY_DELAY_MS);
  } finally {
    clearTimeout(timeout);
    inFlight = false;
  }
};

const markDirty = () => {
  generation += 1;
  localStorage.setItem(DIRTY_KEY, '1');
  schedule();
};

const resumeIfDirty = () => {
  if (localStorage.getItem(DIRTY_KEY)) schedule(0);
};

const onVisibilityChange = () => {
  if (document.visibilityState === 'visible') resumeIfDirty();
};

/**
 * Starts uploading on every change. Returns a function that stops it.
 * Does nothing when the build has no sync key, so the feature is opt-in.
 */
export const startCloudSync = (): (() => void) => {
  if (!isCloudSyncConfigured()) return () => {};

  const unsubscribe = onTrainingDataChanged(markDirty);
  window.addEventListener('online', resumeIfDirty);
  document.addEventListener('visibilitychange', onVisibilityChange);

  // First run on this device, or an edit that never made it up: send it now.
  if (!getLastCloudSync()) localStorage.setItem(DIRTY_KEY, '1');
  resumeIfDirty();

  return () => {
    unsubscribe();
    window.removeEventListener('online', resumeIfDirty);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
};
