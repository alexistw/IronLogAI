// Pure exercise helpers shared by the app and the worker.
//
// Nothing here may touch the DOM, localStorage or any npm package: the worker
// bundles this file too, and the Muse API must compute loads and names exactly
// the way the app does.
import type { EquipmentType, Exercise, ReportLanguage } from '../types';

export const LB_TO_KG = 0.45359237;

// `label` is what goes into the full exercise name; `englishLabel` is only
// shown alongside it in the equipment picker.
export const EQUIPMENT_OPTIONS: { value: EquipmentType; label: string; englishLabel: string }[] = [
  { value: 'machine', label: '器械', englishLabel: 'Machine' },
  { value: 'dumbbell', label: '啞鈴', englishLabel: 'Dumbbell' },
  { value: 'barbell', label: '槓鈴', englishLabel: 'Barbell' },
  { value: 'cable', label: '繩索', englishLabel: 'Cable' },
];

export const isEquipmentType = (value: unknown): value is EquipmentType =>
  EQUIPMENT_OPTIONS.some(option => option.value === value);

// Equipment label + user-entered name: "啞鈴臥推" in Chinese, "Dumbbell Bench
// Press" in English (which needs the space). Legacy records without equipment
// fall back to the bare name.
export const getExerciseFullName = (
  exercise: Pick<Exercise, 'name' | 'equipment'>,
  language: ReportLanguage = 'zh'
): string => {
  const option = EQUIPMENT_OPTIONS.find(o => o.value === exercise.equipment);
  if (!option) return exercise.name;
  return language === 'en'
    ? `${option.englishLabel} ${exercise.name.trim()}`
    : `${option.label}${exercise.name.trim()}`;
};

export const getExerciseEffectiveWeightKg = (exercise: Pick<Exercise, 'weight' | 'weightUnit' | 'weightMode'>): number => {
  const unitMultiplier = exercise.weightUnit === 'lb' ? LB_TO_KG : 1;
  const handMultiplier = exercise.weightMode === 'single_hand' ? 2 : 1;
  return exercise.weight * unitMultiplier * handMultiplier;
};

export const getExerciseVolumeKg = (exercise: Pick<Exercise, 'weight' | 'weightUnit' | 'weightMode' | 'sets' | 'reps'>): number => {
  return getExerciseEffectiveWeightKg(exercise) * exercise.sets * exercise.reps;
};

// Legacy records only carry `assisted`; those were always bodyweight-minus.
export const getBodyweightMode = (
  exercise: Pick<Exercise, 'bodyweightMode' | 'assisted'>
): 'bw_plus' | 'bw_minus' | undefined =>
  exercise.bodyweightMode ?? (exercise.assisted ? 'bw_minus' : undefined);
