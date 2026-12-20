// The weekly-coach data format, shared by the app's AI coach and the worker's
// Muse API so both coaches see the same numbers in the same shape.
//
// Everything works on calendar dates as "YYYY-MM-DD" strings in the lifter's
// own time zone. The worker runs in UTC, so it cannot bucket weeks with local
// Date methods the way the app can; callers convert to a local date first.
import type { Exercise, ReportLanguage, UserProfile } from '../types';
import {
  LB_TO_KG,
  getBodyweightMode,
  getExerciseEffectiveWeightKg,
  getExerciseFullName,
  getExerciseVolumeKg,
} from './exercise';

const INCH_TO_CM = 2.54;
const DAY_MS = 86_400_000;

export const roundOne = (value: number) => Math.round(value * 10) / 10;

// ---------- calendar dates ----------

export const isLocalDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

export const addDays = (localDate: string, days: number): string =>
  new Date(Date.parse(`${localDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Monday of the week containing `localDate`. Weeks run Monday to Sunday. */
export const mondayOf = (localDate: string): string => {
  const day = new Date(`${localDate}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(localDate, day === 0 ? -6 : 1 - day);
};

// ---------- records ----------

export type BodyweightTag = 'BW+' | 'BW-';

/** One logged exercise entry, reduced to what a coach needs. */
export interface CoachRecord {
  date: string; // YYYY-MM-DD, lifter's local date
  movement: string; // equipment + name, e.g. 啞鈴臥推
  sets: number;
  repsPerSet: number;
  effectiveWeightKg: number; // rounded to 0.1 kg
  volumeKg: number; // effective load x sets x reps, unrounded
  bodyweightTag: BodyweightTag | null;
}

export const toCoachRecord = (exercise: Exercise, localDate: string): CoachRecord => {
  const mode = getBodyweightMode(exercise);
  return {
    date: localDate,
    movement: getExerciseFullName(exercise),
    sets: exercise.sets,
    repsPerSet: exercise.reps,
    effectiveWeightKg: roundOne(getExerciseEffectiveWeightKg(exercise)),
    volumeKg: getExerciseVolumeKg(exercise),
    bodyweightTag: mode === 'bw_plus' ? 'BW+' : mode === 'bw_minus' ? 'BW-' : null,
  };
};

// ---------- weekly aggregation ----------

export interface CoachMovementWeek {
  movement: string;
  bodyweightTag: BodyweightTag | null;
  sets: number;
  totalReps: number; // sets x reps-per-set, summed across sessions
  topWeightKg: number;
  volumeKg: number;
}

export interface CoachWeek {
  weekStart: string; // Monday
  weekEnd: string; // Sunday
  totalSets: number;
  totalVolumeKg: number;
  movements: CoachMovementWeek[]; // most sets first
}

const buildWeek = (weekStart: string, records: CoachRecord[]): CoachWeek => {
  const byMovement = new Map<string, CoachMovementWeek>();

  for (const record of records) {
    // Grouped by equipment + name so 啞鈴臥推 and 槓鈴臥推 are tracked separately.
    let movement = byMovement.get(record.movement);
    if (!movement) {
      movement = {
        movement: record.movement,
        bodyweightTag: record.bodyweightTag,
        sets: 0,
        totalReps: 0,
        topWeightKg: 0,
        volumeKg: 0,
      };
      byMovement.set(record.movement, movement);
    }
    movement.sets += record.sets;
    movement.totalReps += record.sets * record.repsPerSet;
    movement.topWeightKg = Math.max(movement.topWeightKg, record.effectiveWeightKg);
    movement.volumeKg += record.volumeKg;
  }

  return {
    weekStart,
    weekEnd: addDays(weekStart, 6),
    totalSets: records.reduce((sum, r) => sum + r.sets, 0),
    totalVolumeKg: records.reduce((sum, r) => sum + r.volumeKg, 0),
    // Array.prototype.sort is stable, so ties keep first-logged order.
    movements: Array.from(byMovement.values()).sort((a, b) => b.sets - a.sets),
  };
};

/**
 * `weekCount` consecutive calendar weeks from the Monday of `firstWeekStart`.
 * A week with no records stays in the list with zero sets: a missed week is
 * real training data, not a gap to discard.
 */
export const buildCoachWeeks = (records: CoachRecord[], firstWeekStart: string, weekCount: number): CoachWeek[] => {
  const byWeek = new Map<string, CoachRecord[]>();
  for (const record of records) {
    const key = mondayOf(record.date);
    const list = byWeek.get(key);
    if (list) list.push(record);
    else byWeek.set(key, [record]);
  }

  const first = mondayOf(firstWeekStart);
  return Array.from({ length: weekCount }, (_, index) => {
    const weekStart = addDays(first, index * 7);
    return buildWeek(weekStart, byWeek.get(weekStart) ?? []);
  });
};

/** Rounds a week for JSON output; aggregation above keeps full precision. */
export const roundCoachWeek = (week: CoachWeek): CoachWeek => ({
  ...week,
  totalVolumeKg: Math.round(week.totalVolumeKg),
  movements: week.movements.map(m => ({
    ...m,
    topWeightKg: roundOne(m.topWeightKg),
    volumeKg: Math.round(m.volumeKg),
  })),
});

export type WeekLabelFormatter = (weekStart: string, weekEnd: string) => string;

const isoWeekLabel: WeekLabelFormatter = (start, end) => `${start} - ${end}`;

const tagSuffix = (tag: BodyweightTag | null) => (tag ? ` [${tag}]` : '');

/** One line per week, the exact text the AI coach is given. */
export const renderCoachWeeks = (weeks: CoachWeek[], formatLabel: WeekLabelFormatter = isoWeekLabel): string =>
  weeks
    .map(week => {
      const movements = week.movements
        .map(m =>
          `${m.movement}${tagSuffix(m.bodyweightTag)}: ${m.sets} sets, ${m.totalReps} total reps, top ${roundOne(m.topWeightKg)}kg, volume ${Math.round(m.volumeKg)}kg`
        )
        .join('; ');
      return `Week ${formatLabel(week.weekStart, week.weekEnd)} | total sets ${week.totalSets} | total volume ${Math.round(week.totalVolumeKg)}kg | movements: ${movements || 'none'}`;
    })
    .join('\n');

// ---------- body metrics ----------

export interface BodyMetrics {
  heightCm: number | null;
  weightKg: number | null;
  /** What the lifter entered, in their own units. */
  entered: {
    height: string | null;
    weight: string | null;
  };
}

export const getBodyMetrics = (profile: UserProfile): BodyMetrics => {
  let heightCm: number | null = null;
  let heightText: string | null = null;
  if (profile.heightUnit === 'ft_in') {
    const ft = profile.heightFt ?? 0;
    const inches = profile.heightIn ?? 0;
    if (ft > 0 || inches > 0) {
      heightCm = roundOne((ft * 12 + inches) * INCH_TO_CM);
      heightText = `${ft} ft ${inches} in`;
    }
  } else if (profile.heightCm) {
    heightCm = profile.heightCm;
    heightText = `${profile.heightCm} cm`;
  }

  let weightKg: number | null = null;
  let weightText: string | null = null;
  if (profile.weightValue) {
    weightKg = profile.weightUnit === 'lb' ? roundOne(profile.weightValue * LB_TO_KG) : profile.weightValue;
    weightText = `${profile.weightValue} ${profile.weightUnit}`;
  }

  return { heightCm, weightKg, entered: { height: heightText, weight: weightText } };
};

export const renderBodyMetrics = (profile: UserProfile): string => {
  const { heightCm, weightKg, entered } = getBodyMetrics(profile);
  const height = !entered.height
    ? '- Height: not provided'
    : profile.heightUnit === 'ft_in'
      ? `- Height: ${entered.height} (~${heightCm} cm)`
      : `- Height: ${entered.height}`;
  const weight = !entered.weight
    ? '- Weight: not provided'
    : profile.weightUnit === 'lb'
      ? `- Weight: ${entered.weight} (~${weightKg} kg)`
      : `- Weight: ${entered.weight}`;
  return `${height}\n${weight}`;
};

// ---------- coaching guidance ----------

/** How to read the numbers. Sent to every coach, human-readable as-is. */
export const COACH_DATA_RULES: string[] = [
  'Every block contains four consecutive calendar weeks. "movements: none" is a real zero-training week and must remain part of the trend.',
  '"sets" and "total reps" are weekly totals across all sessions. Total reps means sets x reps-per-set summed, never reps completed in one set.',
  '"top" is the heaviest effective load that week; "volume" is load x reps, in kg.',
  'The two blocks below are eight consecutive calendar weeks. For the long-term comparison, compare the previous four weeks with the recent four weeks.',
];

/** Facts about the log every coach must know; part of the AI coach's system prompt. */
export const COACH_INTERPRETATION_RULES: string[] = [
  'All loads given to you are normalized to total kilograms (effective weight).',
  'Movement tags: [BW+] = bodyweight plus added weight (heavier = stronger).',
  '[BW-] = bodyweight minus assistance (heavier logged weight = less assistance = improvement).',
];

export interface CoachFocusItem {
  id: string;
  title: string;
  instruction: string;
}

/** What a weekly review must cover, in order. */
export const COACH_FOCUS_ITEMS: CoachFocusItem[] = [
  {
    id: 'recent_trend',
    title: 'Recent 4-week trend',
    instruction: 'A concise recent 4-week trend summary that includes zero-training weeks.',
  },
  {
    id: 'block_comparison',
    title: '8-week block comparison',
    instruction: 'An 8-week comparison of the previous 4-week block versus the recent 4-week block.',
  },
  {
    id: 'muscle_group_balance',
    title: 'Muscle group balance',
    instruction:
      'Analyze training balance and trend by primary muscle group: chest, shoulders, back, and legs. Infer each movement\'s primary group from its name. Do not create a movement-by-movement observations section. If a group has insufficient data, say so instead of guessing.',
  },
  {
    id: 'risks',
    title: 'Risks',
    instruction: 'Key workload, consistency, imbalance, plateau, and recovery risks.',
  },
  {
    id: 'next_week_actions',
    title: 'Next-week actions',
    instruction: 'Practical next-week action steps, organized by those four muscle groups where relevant.',
  },
];

export const COACH_LANGUAGE_RULES: Record<ReportLanguage, string> = {
  zh: 'Write in Traditional Chinese (Taiwan).',
  en: 'Write in English. If a movement name contains non-English words, translate it into English.',
};

export const coachOutputRules = (language: ReportLanguage): string[] => [
  COACH_LANGUAGE_RULES[language],
  'Use short paragraphs or bullet points.',
  'Stay under 280 words.',
  'Be motivating, concrete and practical. No filler, no disclaimers.',
];

export const COACH_ROLE = 'You are a strength training coach reviewing a lifter\'s workout log.';

// ---------- the prompt ----------

export interface WeeklyCoachPromptInput {
  focusWeekLabel: string;
  analysisStartLabel: string;
  analysisEndLabel: string;
  bodyMetricsText: string;
  previousBlockText: string;
  recentBlockText: string;
}

export const buildWeeklyCoachPrompt = (input: WeeklyCoachPromptInput): string => `
Focus week: ${input.focusWeekLabel}
Analysis range: ${input.analysisStartLabel} to ${input.analysisEndLabel}

User body metrics (current):
${input.bodyMetricsText}

Data rules:
${COACH_DATA_RULES.map(rule => `- ${rule}`).join('\n')}

Previous 4-week block:
${input.previousBlockText}

Recent 4-week block:
${input.recentBlockText}

Please provide:
${COACH_FOCUS_ITEMS.map((item, index) => `${index + 1}. ${item.instruction}`).join('\n')}

`;
