// Read-only training-log API for an external coach agent (Meta Muse), plus the
// write endpoint the app uses to push its log here.
//
// The app keeps its log in on-device localStorage. On every save it uploads the
// whole log to POST /v1/sync, which stores one snapshot in KV. Everything else
// under /v1 reads that snapshot.
//
// Two separate secrets, so the key handed to Muse can never overwrite data:
//   SYNC_KEY      header X-Sync-Key  — the app, write only
//   MUSE_API_KEY  header X-API-Key   — Muse, read only
import type { Exercise, ReportLanguage, UserProfile } from '../../types';
import { isEquipmentType } from '../../shared/exercise';
import {
  COACH_DATA_RULES,
  COACH_FOCUS_ITEMS,
  COACH_INTERPRETATION_RULES,
  COACH_ROLE,
  CoachRecord,
  addDays,
  buildCoachWeeks,
  buildWeeklyCoachPrompt,
  coachOutputRules,
  getBodyMetrics,
  isLocalDate,
  mondayOf,
  renderBodyMetrics,
  renderCoachWeeks,
  roundCoachWeek,
  roundOne,
  toCoachRecord,
} from '../../shared/coachData';
import { buildOpenApiDocument } from './openapi';

export interface MuseEnv {
  IRONLOG_DATA?: KVNamespace;
  MUSE_API_KEY?: string;
  SYNC_KEY?: string;
}

const SNAPSHOT_KEY = 'snapshot:v1';
const MAX_SYNC_BYTES = 5 * 1024 * 1024;
const MAX_EXERCISES = 50_000;
const FALLBACK_TIME_ZONE = 'Asia/Taipei';

interface StoredSnapshot {
  version: 1;
  syncedAt: string; // ISO, server clock
  timeZone: string; // IANA zone of the device, used to turn timestamps into local dates
  exercises: Exercise[];
  userProfile: UserProfile;
}

type Json = (body: unknown, status: number) => Response;

const errorBody = (error: string, code: string) => ({ error, code });

// ---------- auth ----------

const sha256 = async (value: string) =>
  crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));

/** Constant-time comparison; hashing first makes the lengths equal. */
const keyMatches = async (provided: string | null, expected: string): Promise<boolean> => {
  if (!provided) return false;
  const [a, b] = await Promise.all([sha256(provided), sha256(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
};

// ---------- validation of what the app uploads ----------

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isValidTimeZone = (zone: unknown): zone is string => {
  if (typeof zone !== 'string' || zone === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const sanitizeExercise = (raw: any): Exercise | null => {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.name !== 'string' || raw.name.trim() === '') return null;
  if (!isFiniteNumber(raw.sets) || !isFiniteNumber(raw.reps) || !isFiniteNumber(raw.weight)) return null;
  if (typeof raw.date !== 'string' || Number.isNaN(Date.parse(raw.date))) return null;

  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    name: raw.name,
    equipment: isEquipmentType(raw.equipment) ? raw.equipment : undefined,
    sets: raw.sets,
    reps: raw.reps,
    weight: raw.weight,
    weightUnit: raw.weightUnit === 'lb' ? 'lb' : 'kg',
    weightMode: raw.weightMode === 'single_hand' ? 'single_hand' : 'double_hand',
    date: raw.date,
    timestamp: isFiniteNumber(raw.timestamp) ? raw.timestamp : Date.parse(raw.date),
    assisted: typeof raw.assisted === 'boolean' ? raw.assisted : undefined,
    bodyweightMode: raw.bodyweightMode === 'bw_plus' || raw.bodyweightMode === 'bw_minus' ? raw.bodyweightMode : undefined,
  };
};

const sanitizeProfile = (raw: any): UserProfile => {
  const positive = (v: unknown) => (isFiniteNumber(v) && v > 0 ? v : null);
  const inches = isFiniteNumber(raw?.heightIn) && raw.heightIn >= 0 ? Math.min(raw.heightIn, 11) : null;
  return {
    heightUnit: raw?.heightUnit === 'ft_in' ? 'ft_in' : 'cm',
    heightCm: positive(raw?.heightCm),
    heightFt: positive(raw?.heightFt),
    heightIn: inches,
    weightUnit: raw?.weightUnit === 'lb' ? 'lb' : 'kg',
    weightValue: positive(raw?.weightValue),
  };
};

// ---------- reading ----------

const localDateFormatter = (timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

const toRecords = (snapshot: StoredSnapshot): CoachRecord[] => {
  const format = localDateFormatter(snapshot.timeZone);
  return snapshot.exercises
    .map(ex => toCoachRecord(ex, format.format(new Date(ex.date))))
    .sort((a, b) => a.date.localeCompare(b.date));
};

const todayIn = (timeZone: string) => localDateFormatter(timeZone).format(new Date());

const readSnapshot = async (kv: KVNamespace): Promise<StoredSnapshot | null> =>
  kv.get<StoredSnapshot>(SNAPSHOT_KEY, 'json');

// ---------- handlers ----------

const handleSync = async (request: Request, env: MuseEnv, kv: KVNamespace, json: Json) => {
  if (!env.SYNC_KEY) {
    return json(errorBody('Sync is not configured', 'not_configured'), 503);
  }
  if (!(await keyMatches(request.headers.get('x-sync-key'), env.SYNC_KEY))) {
    return json(errorBody('Invalid or missing X-Sync-Key', 'unauthorized'), 401);
  }

  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > MAX_SYNC_BYTES) {
    return json(errorBody('Payload too large', 'payload_too_large'), 413);
  }

  let body: any;
  try {
    const text = await request.text();
    if (text.length > MAX_SYNC_BYTES) {
      return json(errorBody('Payload too large', 'payload_too_large'), 413);
    }
    body = JSON.parse(text);
  } catch {
    return json(errorBody('Body must be JSON', 'invalid_json'), 400);
  }

  if (!Array.isArray(body?.exercises) || body.exercises.length > MAX_EXERCISES) {
    return json(errorBody('exercises must be an array', 'invalid_body'), 400);
  }

  const exercises = body.exercises
    .map(sanitizeExercise)
    .filter((ex: Exercise | null): ex is Exercise => ex !== null);

  const snapshot: StoredSnapshot = {
    version: 1,
    syncedAt: new Date().toISOString(),
    timeZone: isValidTimeZone(body.timeZone) ? body.timeZone : FALLBACK_TIME_ZONE,
    exercises,
    userProfile: sanitizeProfile(body.userProfile),
  };

  await kv.put(SNAPSHOT_KEY, JSON.stringify(snapshot));

  return json(
    {
      ok: true,
      syncedAt: snapshot.syncedAt,
      exercisesStored: exercises.length,
      exercisesDropped: body.exercises.length - exercises.length,
    },
    200
  );
};

const handleProfile = (snapshot: StoredSnapshot, json: Json) =>
  json({ syncedAt: snapshot.syncedAt, ...getBodyMetrics(snapshot.userProfile) }, 200);

const handleWorkouts = (snapshot: StoredSnapshot, url: URL, json: Json) => {
  const today = todayIn(snapshot.timeZone);
  const from = url.searchParams.get('from') ?? addDays(mondayOf(today), -7 * 7);
  const to = url.searchParams.get('to') ?? today;

  if (!isLocalDate(from) || !isLocalDate(to)) {
    return json(errorBody('from and to must be YYYY-MM-DD', 'invalid_date'), 400);
  }
  if (from > to) {
    return json(errorBody('from must not be after to', 'invalid_range'), 400);
  }

  const records = toRecords(snapshot)
    .filter(r => r.date >= from && r.date <= to)
    .map(r => ({ ...r, volumeKg: roundOne(r.volumeKg) }));

  return json(
    {
      syncedAt: snapshot.syncedAt,
      timeZone: snapshot.timeZone,
      from,
      to,
      count: records.length,
      records,
    },
    200
  );
};

const handleCoachData = (snapshot: StoredSnapshot, url: URL, json: Json) => {
  const week = url.searchParams.get('week') ?? todayIn(snapshot.timeZone);
  if (!isLocalDate(week)) {
    return json(errorBody('week must be YYYY-MM-DD', 'invalid_date'), 400);
  }

  // Same window as the in-app coach: the focus week plus the seven before it.
  const focusWeekStart = mondayOf(week);
  const analysisStart = addDays(focusWeekStart, -7 * 7);
  const analysisEnd = addDays(focusWeekStart, 6);
  const weeks = buildCoachWeeks(
    toRecords(snapshot).filter(r => r.date >= analysisStart && r.date <= analysisEnd),
    analysisStart,
    8
  );
  const previous = weeks.slice(0, 4);
  const recent = weeks.slice(-4);

  return json(
    {
      syncedAt: snapshot.syncedAt,
      timeZone: snapshot.timeZone,
      focusWeek: { start: focusWeekStart, end: analysisEnd },
      analysisRange: { start: analysisStart, end: analysisEnd },
      bodyMetrics: getBodyMetrics(snapshot.userProfile),
      dataRules: COACH_DATA_RULES,
      previousBlock: previous.map(roundCoachWeek),
      recentBlock: recent.map(roundCoachWeek),
      // The exact text the in-app AI coach receives for this window.
      promptText: buildWeeklyCoachPrompt({
        focusWeekLabel: focusWeekStart,
        analysisStartLabel: analysisStart,
        analysisEndLabel: analysisEnd,
        bodyMetricsText: renderBodyMetrics(snapshot.userProfile),
        previousBlockText: renderCoachWeeks(previous),
        recentBlockText: renderCoachWeeks(recent),
      }).trim(),
    },
    200
  );
};

const handleCoachFocus = (url: URL, json: Json) => {
  const lang = url.searchParams.get('lang') ?? 'zh';
  if (lang !== 'zh' && lang !== 'en') {
    return json(errorBody('lang must be zh or en', 'invalid_lang'), 400);
  }
  const language: ReportLanguage = lang;

  return json(
    {
      language,
      role: COACH_ROLE,
      interpretationRules: COACH_INTERPRETATION_RULES,
      dataRules: COACH_DATA_RULES,
      focusItems: COACH_FOCUS_ITEMS,
      outputRules: coachOutputRules(language),
    },
    200
  );
};

/**
 * Handles every /v1 route. Returns null for paths outside /v1 so the caller
 * can fall through to its own routing.
 */
export const handleV1 = async (request: Request, env: MuseEnv, url: URL, json: Json): Promise<Response | null> => {
  if (!url.pathname.startsWith('/v1/')) return null;
  const route = `${request.method} ${url.pathname.replace(/\/+$/, '')}`;

  if (route === 'GET /v1/openapi.json') {
    return json(buildOpenApiDocument(url.origin), 200);
  }

  const kv = env.IRONLOG_DATA;
  if (!kv) {
    return json(errorBody('Storage is not configured', 'not_configured'), 503);
  }

  if (route === 'POST /v1/sync') {
    return handleSync(request, env, kv, json);
  }

  const readRoutes = ['GET /v1/profile', 'GET /v1/workouts', 'GET /v1/coach/data', 'GET /v1/coach/focus'];
  if (!readRoutes.includes(route)) {
    const knownPath = readRoutes.some(r => r.endsWith(` ${url.pathname}`)) || url.pathname === '/v1/sync';
    return knownPath
      ? json(errorBody('Method not allowed', 'method_not_allowed'), 405)
      : json(errorBody('Not found', 'not_found'), 404);
  }

  if (!env.MUSE_API_KEY) {
    return json(errorBody('API key is not configured', 'not_configured'), 503);
  }
  if (!(await keyMatches(request.headers.get('x-api-key'), env.MUSE_API_KEY))) {
    return json(errorBody('Invalid or missing X-API-Key', 'unauthorized'), 401);
  }

  // Guidance does not depend on the log, so it works before the first sync.
  if (route === 'GET /v1/coach/focus') {
    return handleCoachFocus(url, json);
  }

  const snapshot = await readSnapshot(kv);
  if (!snapshot) {
    return json(errorBody('No training data has been synced yet', 'no_data'), 404);
  }

  switch (route) {
    case 'GET /v1/profile':
      return handleProfile(snapshot, json);
    case 'GET /v1/workouts':
      return handleWorkouts(snapshot, url, json);
    default:
      return handleCoachData(snapshot, url, json);
  }
};
