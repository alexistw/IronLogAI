import { Exercise, UserProfile } from '../types';
import { normalizeWeightMode, normalizeWeightUnit, getExerciseEffectiveWeightKg, LB_TO_KG } from '../utils';

const STORAGE_KEY = 'ironlog_exercises';
const USER_PROFILE_KEY = 'ironlog_user_profile';
const STATS_REPORT_STATE_KEY = 'ironlog_stats_report_state';

export type StoredStatsReportEntry = {
  weekId: string;
  report: string;
  updatedAt: string;
};

export type StoredStatsReportState = {
  selectedWeekStart: string | null;
  reportPage: 'weekly' | 'ai';
  aiReports: StoredStatsReportEntry[];
};

// Fired after any write to the training log or the body profile — the data
// the cloud sync uploads. AI report state is local-only and does not fire it.
type DataChangeListener = () => void;
const dataChangeListeners = new Set<DataChangeListener>();

export const onTrainingDataChanged = (listener: DataChangeListener): (() => void) => {
  dataChangeListeners.add(listener);
  return () => dataChangeListeners.delete(listener);
};

const notifyTrainingDataChanged = () => {
  dataChangeListeners.forEach(listener => {
    try {
      listener();
    } catch (e) {
      console.error('Training data listener failed', e);
    }
  });
};

const writeExercises = (exercises: Exercise[]): void => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(exercises));
  notifyTrainingDataChanged();
};

export const saveExercise = (exercise: Exercise): void => {
  const exercises = getExercises();
  exercises.push(exercise);
  writeExercises(exercises);
};

export const getExercises = (): Exercise[] => {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];

    return parsed.map((ex: any) => ({
      ...ex,
      weightUnit: normalizeWeightUnit(ex?.weightUnit),
      weightMode: normalizeWeightMode(ex?.weightMode),
      plateWeightUnitInput: ex?.plateWeightUnitInput ? normalizeWeightUnit(ex.plateWeightUnitInput) : undefined,
      plateCalculationMode: ex?.plateCalculationMode ? normalizeWeightMode(ex.plateCalculationMode) : undefined,
      unloadedBarWeightUnit: ex?.unloadedBarWeightUnit ? normalizeWeightUnit(ex.unloadedBarWeightUnit) : undefined,
    }));
  } catch (e) {
    console.error("Failed to parse exercises", e);
    return [];
  }
};

export const deleteExercise = (id: string): void => {
  const exercises = getExercises().filter(ex => ex.id !== id);
  writeExercises(exercises);
};

// One-time migration: tag pull-up related exercises logged before BW mode existed
// and recompute weight as (bodyWeight - assistanceKg).
// Guarded by a flag so it runs at most once: re-running it on records the user
// has since edited would treat the effective weight as assistance and invert the values.
const PULLUP_MIGRATION_FLAG_KEY = 'ironlog_migration_pullup_bw_minus_v1';

export const migrateAssistPullUpsToBwMinus = (): void => {
  if (localStorage.getItem(PULLUP_MIGRATION_FLAG_KEY)) return;
  const exercises = getExercises();
  const profile = getUserProfile();
  const bodyWeightKg = profile.weightValue !== null
    ? (profile.weightUnit === 'lb' ? profile.weightValue * LB_TO_KG : profile.weightValue)
    : null;

  const PULLUP_PATTERN = /引體向上/;
  let changed = false;
  const migrated = exercises.map(ex => {
    // Records that already carry BW-mode input were saved by the current form — never touch them.
    const hasBwInput = ex.assistanceWeight !== undefined || ex.assistanceWeightInput !== undefined;
    const needsMigration = !hasBwInput && (!ex.bodyweightMode || ex.bodyweightMode === 'bw_minus');
    if (!PULLUP_PATTERN.test(ex.name) || !needsMigration) return ex;
    changed = true;
    const assistanceKg = Math.round(getExerciseEffectiveWeightKg(ex) * 100) / 100;
    const effectiveKg = bodyWeightKg !== null
      ? Math.max(0, Math.round((bodyWeightKg - assistanceKg) * 100) / 100)
      : assistanceKg;
    return {
      ...ex,
      weight: effectiveKg,
      weightUnit: 'kg' as const,
      weightMode: 'double_hand' as const,
      bodyweightMode: 'bw_minus' as const,
      assisted: true,
      assistanceWeight: assistanceKg,
      assistanceWeightInput: assistanceKg,
      assistanceWeightUnitInput: 'kg' as const,
    };
  });
  if (changed) {
    writeExercises(migrated);
  }
  localStorage.setItem(PULLUP_MIGRATION_FLAG_KEY, '1');
};

export const clearAllData = (): void => {
  localStorage.removeItem(STORAGE_KEY);
  notifyTrainingDataChanged();
};

export const getUserProfile = (): UserProfile => {
  const stored = localStorage.getItem(USER_PROFILE_KEY);
  if (!stored) {
    return {
      heightUnit: 'cm',
      heightCm: null,
      heightFt: null,
      heightIn: null,
      weightUnit: 'kg',
      weightValue: null,
    };
  }

  try {
    const parsed = JSON.parse(stored);

    const normalizePositiveNumber = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
    const normalizeNonNegativeNumber = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

    const heightUnit: UserProfile['heightUnit'] = parsed?.heightUnit === 'ft_in' ? 'ft_in' : 'cm';
    const weightUnit: UserProfile['weightUnit'] = parsed?.weightUnit === 'lb' ? 'lb' : 'kg';

    const legacyHeightCm = normalizePositiveNumber(parsed?.heightCm);
    const legacyWeightKg = normalizePositiveNumber(parsed?.weightKg);

    const heightCm = normalizePositiveNumber(parsed?.heightCm);
    const heightFt = normalizePositiveNumber(parsed?.heightFt);
    const heightInRaw = normalizeNonNegativeNumber(parsed?.heightIn);
    const heightIn = heightInRaw !== null ? Math.min(heightInRaw, 11) : null;
    const weightValue = normalizePositiveNumber(parsed?.weightValue);

    return {
      heightUnit,
      heightCm: heightCm ?? legacyHeightCm,
      heightFt,
      heightIn,
      weightUnit,
      weightValue: weightValue ?? legacyWeightKg,
    };
  } catch (e) {
    console.error("Failed to parse user profile", e);
    return {
      heightUnit: 'cm',
      heightCm: null,
      heightFt: null,
      heightIn: null,
      weightUnit: 'kg',
      weightValue: null,
    };
  }
};

export const saveUserProfile = (profile: UserProfile): void => {
  const normalizePositiveNumber = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  const normalizeNonNegativeNumber = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

  const normalized: UserProfile = {
    heightUnit: profile.heightUnit === 'ft_in' ? 'ft_in' : 'cm',
    heightCm: normalizePositiveNumber(profile.heightCm),
    heightFt: normalizePositiveNumber(profile.heightFt),
    heightIn: (() => {
      const inches = normalizeNonNegativeNumber(profile.heightIn);
      return inches !== null ? Math.min(inches, 11) : null;
    })(),
    weightUnit: profile.weightUnit === 'lb' ? 'lb' : 'kg',
    weightValue: normalizePositiveNumber(profile.weightValue),
  };

  localStorage.setItem(USER_PROFILE_KEY, JSON.stringify(normalized));
  notifyTrainingDataChanged();
};

export const getStatsReportState = (): StoredStatsReportState => {
  const stored = localStorage.getItem(STATS_REPORT_STATE_KEY);
  if (!stored) {
    return {
      selectedWeekStart: null,
      reportPage: 'weekly',
      aiReports: [],
    };
  }

  try {
    const parsed = JSON.parse(stored);
    const aiReports = Array.isArray(parsed?.aiReports)
      ? parsed.aiReports
          .filter((entry: any) => typeof entry?.weekId === 'string' && typeof entry?.report === 'string')
          .map((entry: any) => ({
            weekId: entry.weekId,
            report: entry.report,
            updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString(),
          }))
      : [];

    return {
      selectedWeekStart: typeof parsed?.selectedWeekStart === 'string' ? parsed.selectedWeekStart : null,
      reportPage: parsed?.reportPage === 'ai' ? 'ai' : 'weekly',
      aiReports,
    };
  } catch (e) {
    console.error("Failed to parse stats report state", e);
    return {
      selectedWeekStart: null,
      reportPage: 'weekly',
      aiReports: [],
    };
  }
};

export const saveStatsReportState = (state: StoredStatsReportState): void => {
  localStorage.setItem(STATS_REPORT_STATE_KEY, JSON.stringify(state));
};

// Bulk write of the whole log, used by add/edit and by backup restore. Callers
// are responsible for sanitizing entries first; getExercises() still normalizes
// units on the way back out.
export const replaceAllExercises = (exercises: Exercise[]): void => {
  writeExercises(exercises);
};
