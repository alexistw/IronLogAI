import React from 'react';
import { Exercise } from '../types';
import { Trash2, Dumbbell, Repeat, Layers, Pencil, TrendingUp } from 'lucide-react';
import { getExerciseEffectiveWeightKg, getEquipmentDisplayLabel } from '../utils';

interface ExerciseCardProps {
  exercise: Exercise;
  previousBest: { weightKg: number; date: string } | null;
  onDelete: (id: string) => void;
  onEdit: (exercise: Exercise) => void;
}

export const ExerciseCard: React.FC<ExerciseCardProps> = ({ exercise, previousBest, onDelete, onEdit }) => {
  const totalWeightKg = Math.round(getExerciseEffectiveWeightKg(exercise) * 100) / 100;
  const equipmentLabel = getEquipmentDisplayLabel(exercise.equipment);

  const formatShortDate = (dateStr: string) => {
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  };

  return (
    <div className="bg-card rounded-2xl p-4 mb-3 border border-slate-700/50 shadow-sm group">
      <div className="flex items-start justify-between gap-3 mb-1">
        <div className="min-w-0">
          {equipmentLabel && (
            <p className="text-xs font-semibold text-primary mb-0.5">{equipmentLabel}</p>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-white font-semibold text-lg leading-tight">{exercise.name}</h3>
            {(exercise.bodyweightMode === 'bw_plus') && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-blue-500/15 text-blue-400 border border-blue-500/30 shrink-0">
                BW+
              </span>
            )}
            {(exercise.bodyweightMode === 'bw_minus' || (!exercise.bodyweightMode && exercise.assisted)) && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30 shrink-0">
                Assisted
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0 -mr-1">
          <button
            onClick={() => onEdit(exercise)}
            className="p-2 text-slate-600 hover:text-emerald-400 hover:bg-slate-700/50 rounded-full transition-colors"
            aria-label="Edit exercise"
          >
            <Pencil size={18} />
          </button>
          <button
            onClick={() => onDelete(exercise.id)}
            className="p-2 text-slate-600 hover:text-red-500 hover:bg-slate-700/50 rounded-full transition-colors"
            aria-label="Delete exercise"
          >
            <Trash2 size={18} />
          </button>
        </div>
      </div>
      <div>
        <div className="flex items-center gap-4 text-slate-400 text-sm">
          <div className="flex items-center gap-1">
            <Layers size={14} className="text-primary" />
            <span>{exercise.sets} Sets</span>
          </div>
          <div className="flex items-center gap-1">
            <Repeat size={14} className="text-secondary" />
            <span>{exercise.reps} Reps</span>
          </div>
          <div className="flex items-center gap-1">
            <Dumbbell size={14} className="text-accent" />
            <span>{totalWeightKg} kg (total 總重)</span>
          </div>
        </div>
        {previousBest && (
          <div className="flex items-center gap-1 mt-2 text-xs text-slate-500">
            <TrendingUp size={12} className="text-slate-600 shrink-0" />
            <span>
              上次最重 Prev best: <span className="text-slate-400 font-medium">{previousBest.weightKg} kg</span>
              <span className="ml-1">({formatShortDate(previousBest.date)})</span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
