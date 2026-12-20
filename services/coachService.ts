import { Exercise, ReportLanguage, UserProfile } from '../types';
import {
  buildCoachWeeks,
  buildWeeklyCoachPrompt,
  renderBodyMetrics,
  renderCoachWeeks,
  toCoachRecord,
} from '../shared/coachData';
import { requestCoach } from './aiClient';

// The data format itself lives in shared/coachData.ts, so the Muse API on the
// worker hands its coach exactly what this coach is given.

const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" of a Date in the device's time zone. */
const toLocalDateString = (date: Date): string =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const fromLocalDateString = (localDate: string): Date => {
  const [y, m, d] = localDate.split('-').map(Number);
  return new Date(y, m - 1, d);
};

// Same labels the coach always saw: the device's own date format.
const formatWeekLabel = (weekStart: string, weekEnd: string) =>
  `${fromLocalDateString(weekStart).toLocaleDateString()} - ${fromLocalDateString(weekEnd).toLocaleDateString()}`;

export const generateWeeklyAnalysis = async (
  exercises: Exercise[],
  focusWeekStart: Date,
  analysisStart: Date,
  analysisEnd: Date,
  userProfile: UserProfile,
  language: ReportLanguage
): Promise<string> => {
  if (exercises.length === 0) {
    return "No workouts recorded in the selected analysis window.";
  }

  // Keep the full calendar timeline: eight consecutive weeks, empty ones included.
  const records = exercises.map(ex => toCoachRecord(ex, toLocalDateString(new Date(ex.date))));
  const weeks = buildCoachWeeks(records, toLocalDateString(analysisStart), 8);

  const prompt = buildWeeklyCoachPrompt({
    focusWeekLabel: focusWeekStart.toLocaleDateString(),
    analysisStartLabel: analysisStart.toLocaleDateString(),
    analysisEndLabel: analysisEnd.toLocaleDateString(),
    bodyMetricsText: renderBodyMetrics(userProfile),
    previousBlockText: renderCoachWeeks(weeks.slice(0, 4), formatWeekLabel),
    recentBlockText: renderCoachWeeks(weeks.slice(-4), formatWeekLabel),
  });

  // Throws on failure rather than returning the error text as the report —
  // the caller persists whatever comes back, so a returned error message ended
  // up saved as that week's analysis until it was manually regenerated.
  const task = language === 'en' ? 'weekly-coach-en' : 'weekly-coach';
  const { text, model } = await requestCoach(task, prompt);

  // Appended client-side after the response, so the model never writes it and
  // it does not count toward the reply's word limit.
  return `${text.trimEnd()}\n\n— Model: ${model ?? 'unknown'}`;
};
