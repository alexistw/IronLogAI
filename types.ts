export type WeightUnit = 'kg' | 'lb';
export type WeightMode = 'single_hand' | 'double_hand';
export type EquipmentType = 'machine' | 'dumbbell' | 'barbell' | 'cable';
export type ReportLanguage = 'zh' | 'en';

export interface Exercise {
  id: string;
  name: string; // user-entered movement name, without the equipment prefix
  equipment?: EquipmentType; // absent on legacy records logged before this field existed
  sets: number;
  reps: number;
  weight: number;
  weightUnit: WeightUnit;
  weightMode: WeightMode;
  // Keep the original form input so edit mode can restore user-entered values.
  plateWeightInput?: number;
  plateWeightUnitInput?: WeightUnit;
  plateCalculationMode?: WeightMode;
  unloadedBarWeight?: number;
  unloadedBarWeightUnit?: WeightUnit;
  date: string; // ISO string
  timestamp: number;
  assisted?: boolean; // legacy — kept for backward compat; prefer bodyweightMode
  bodyweightMode?: 'bw_plus' | 'bw_minus'; // bw_plus = BW + added weight; bw_minus = BW - assistance
  assistanceWeight?: number; // stored in kg
  assistanceWeightInput?: number; // raw user input for edit round-trip
  assistanceWeightUnitInput?: WeightUnit;
}

export interface WeeklySummary {
  weekStart: string;
  totalWorkouts: number;
  totalVolume: number; // sets * reps * weight
  topExercise: string;
  aiAnalysis?: string;
}

export interface UserProfile {
  heightUnit: 'cm' | 'ft_in';
  heightCm: number | null;
  heightFt: number | null;
  heightIn: number | null;
  weightUnit: 'kg' | 'lb';
  weightValue: number | null;
}

export enum Tab {
  LOG = 'LOG',
  STATS = 'STATS',
  SETTINGS = 'SETTINGS'
}
