// Allowlisted tasks. The app may only ask for one of these — the proxy is not
// a general-purpose LLM endpoint, which keeps the blast radius small if the
// endpoint URL leaks.
//
// System prompts live here rather than in the app so tone, language and length
// can be retuned by redeploying the worker, with no App Store review cycle.
// The wording itself is in shared/coachData.ts, which the Muse API serves too.
import type { ReportLanguage } from '../../types';
import { COACH_INTERPRETATION_RULES, COACH_ROLE, coachOutputRules } from '../../shared/coachData';

export interface TaskDefinition {
  system: string;
  maxTokens: number;
  temperature?: number;
  maxPromptChars: number;
}

// The weekly coach comes in one variant per report language. Everything but
// the language rule is shared so the two reports stay comparable.
const weeklyCoach = (language: ReportLanguage): TaskDefinition => ({
  system: [
    COACH_ROLE,
    ...COACH_INTERPRETATION_RULES,
    '',
    'Output rules:',
    ...coachOutputRules(language).map(rule => `- ${rule}`),
  ].join('\n'),
  maxTokens: 4096,
  temperature: 0.7,
  maxPromptChars: 24_000,
});

export const TASKS: Record<string, TaskDefinition> = {
  'weekly-coach': weeklyCoach('zh'),
  'weekly-coach-en': weeklyCoach('en'),
};

export const isKnownTask = (task: string): task is keyof typeof TASKS =>
  Object.prototype.hasOwnProperty.call(TASKS, task);
