import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Exercise, ReportLanguage, UserProfile } from '../types';
import { getMonday, getWeekId, getExerciseEffectiveWeightKg, getExerciseVolumeKg, getExerciseFullName, getEquipmentDisplayLabel } from '../utils';
import { generateWeeklyAnalysis } from '../services/coachService';
import { describeAiError, formatAiErrorForLog } from '../services/aiClient';
import { getStatsReportState, saveStatsReportState } from '../services/storageService';
import {
  BarChart, Bar, XAxis, Tooltip, ResponsiveContainer, CartesianGrid
} from 'recharts';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Sparkles, TrendingUp, CalendarDays, Loader2, Sun, Dumbbell, Table2, AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from './Button';

interface StatsReportProps {
  exercises: Exercise[];
  userProfile: UserProfile;
}

type ReportPage = 'weekly' | 'ai';

export const StatsReport: React.FC<StatsReportProps> = ({ exercises, userProfile }) => {
  const persistedState = useMemo(() => getStatsReportState(), []);
  const [selectedWeekStart, setSelectedWeekStart] = useState<Date>(() => {
    if (!persistedState.selectedWeekStart) return getMonday(new Date());

    const storedDate = new Date(persistedState.selectedWeekStart);
    return Number.isNaN(storedDate.getTime()) ? getMonday(new Date()) : getMonday(storedDate);
  });
  const [reportPage, setReportPage] = useState<ReportPage>(persistedState.reportPage);
  const [aiReportsByWeek, setAiReportsByWeek] = useState<Record<string, string>>(() =>
    persistedState.aiReports.reduce<Record<string, string>>((acc, entry) => {
      acc[entry.weekId] = entry.report;
      return acc;
    }, {})
  );
  const [loading, setLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [showLanguagePicker, setShowLanguagePicker] = useState(false);
  // Language of the most recent attempt, so Retry repeats it without asking again.
  const [lastLanguage, setLastLanguage] = useState<ReportLanguage>('zh');
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const touchDeltaRef = useRef({ x: 0, y: 0 });
  const SWIPE_THRESHOLD_PX = 50;
  const HORIZONTAL_SWIPE_RATIO = 1.2;

  const analysisWindow = useMemo(() => {
    const start = new Date(selectedWeekStart);
    start.setDate(start.getDate() - (7 * 7));
    start.setHours(0, 0, 0, 0);

    const end = new Date(selectedWeekStart);
    end.setDate(end.getDate() + 7);
    end.setHours(0, 0, 0, 0);

    return {
      start,
      end,
      exercises: exercises.filter(ex => {
        const exDate = new Date(ex.date).getTime();
        return exDate >= start.getTime() && exDate < end.getTime();
      }),
    };
  }, [exercises, selectedWeekStart]);

  const analysisEndDate = useMemo(
    () => new Date(analysisWindow.end.getTime() - 86400000),
    [analysisWindow.end]
  );
  const selectedWeekId = useMemo(() => getWeekId(selectedWeekStart), [selectedWeekStart]);
  const aiReport = aiReportsByWeek[selectedWeekId] ?? null;

  const weeklyExercises = useMemo(() => {
    const weekStartMs = selectedWeekStart.getTime();
    const weekEndMs = weekStartMs + (7 * 24 * 60 * 60 * 1000);

    return exercises.filter(ex => {
      const exDate = new Date(ex.date).getTime();
      return exDate >= weekStartMs && exDate < weekEndMs;
    });
  }, [exercises, selectedWeekStart]);

  const dailyChartData = useMemo(() => {
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const data = days.map(day => ({ name: day, sets: 0 }));

    weeklyExercises.forEach(ex => {
      const d = new Date(ex.date);
      const dayIndex = d.getDay() === 0 ? 6 : d.getDay() - 1;
      if (data[dayIndex]) {
        data[dayIndex].sets += ex.sets;
      }
    });

    return data;
  }, [weeklyExercises]);

  const groupedStats = useMemo(() => {
    const groups: Record<string, {
      name: string,
      equipment: Exercise['equipment'],
      totalVolumeKg: number,
      weights: Record<string, { weightKg: number; reps: number }>
    }> = {};

    weeklyExercises.forEach(ex => {
      // Grouped by the full name; equipment and name are kept apart for the
      // two-line heading.
      const fullName = getExerciseFullName(ex);
      if (!groups[fullName]) {
        groups[fullName] = { name: ex.name, equipment: ex.equipment, totalVolumeKg: 0, weights: {} };
      }

      const entryReps = ex.sets * ex.reps;
      const effectiveWeightKg = Math.round(getExerciseEffectiveWeightKg(ex) * 100) / 100;
      const weightKey = String(effectiveWeightKg);

      if (!groups[fullName].weights[weightKey]) {
        groups[fullName].weights[weightKey] = {
          weightKg: effectiveWeightKg,
          reps: 0,
        };
      }

      groups[fullName].weights[weightKey].reps += entryReps;
      groups[fullName].totalVolumeKg += getExerciseVolumeKg(ex);
    });

    return Object.entries(groups)
      .map(([fullName, data]) => ({
        fullName,
        name: data.name,
        equipmentLabel: getEquipmentDisplayLabel(data.equipment),
        totalVolumeKg: data.totalVolumeKg,
        weights: Object.values(data.weights).sort((a, b) => b.weightKg - a.weightKg)
      }))
      .sort((a, b) => b.totalVolumeKg - a.totalVolumeKg);
  }, [weeklyExercises]);

  const totalSets = weeklyExercises.reduce((acc, curr) => acc + curr.sets, 0);
  const totalVolume = weeklyExercises.reduce((acc, curr) => acc + getExerciseVolumeKg(curr), 0);

  const handleGenerateReport = async (language: ReportLanguage) => {
    setShowLanguagePicker(false);
    setLastLanguage(language);
    setLoading(true);
    setAiError(null);

    try {
      const report = await generateWeeklyAnalysis(
        analysisWindow.exercises,
        selectedWeekStart,
        analysisWindow.start,
        analysisEndDate,
        userProfile,
        language
      );
      setAiReportsByWeek(prev => ({
        ...prev,
        [selectedWeekId]: report,
      }));
    } catch (error) {
      // Leave aiReportsByWeek untouched: a transient failure must not persist
      // as this week's report, nor overwrite one that already generated fine.
      console.error(`AI coach request failed: ${formatAiErrorForLog(error)}`);
      setAiError(describeAiError(error));
    } finally {
      setLoading(false);
    }
  };

  const shiftWeek = (direction: 'prev' | 'next') => {
    const newDate = new Date(selectedWeekStart);
    newDate.setDate(selectedWeekStart.getDate() + (direction === 'next' ? 7 : -7));
    setSelectedWeekStart(newDate);
  };

  useEffect(() => {
    if (!showLanguagePicker) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowLanguagePicker(false);
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [showLanguagePicker]);

  // The error belongs to one week's generation attempt, so don't let it follow
  // the user to a week they have not tried yet.
  useEffect(() => {
    setAiError(null);
  }, [selectedWeekId]);

  useEffect(() => {
    const aiReports = Object.entries(aiReportsByWeek).map(([weekId, report]) => ({
      weekId,
      report,
      updatedAt: new Date().toISOString(),
    }));

    saveStatsReportState({
      selectedWeekStart: selectedWeekStart.toISOString(),
      reportPage,
      aiReports,
    });
  }, [aiReportsByWeek, reportPage, selectedWeekStart]);

  const now = new Date();
  const isMonday = now.getDay() === 1;
  const isAfterNoon = now.getHours() >= 12;
  const isViewingCurrentWeek = getWeekId(selectedWeekStart) === getWeekId(now);
  const previousWeekDate = new Date(now);
  previousWeekDate.setDate(previousWeekDate.getDate() - 7);
  const isViewingPreviousWeek = getWeekId(selectedWeekStart) === getWeekId(getMonday(previousWeekDate));

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const touch = e.touches[0];
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    touchDeltaRef.current = { x: 0, y: 0 };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchStartRef.current || e.touches.length !== 1) return;
    const touch = e.touches[0];
    touchDeltaRef.current = {
      x: touch.clientX - touchStartRef.current.x,
      y: touch.clientY - touchStartRef.current.y,
    };
  };

  const resetTouch = () => {
    touchStartRef.current = null;
    touchDeltaRef.current = { x: 0, y: 0 };
  };

  const handleTouchEnd = () => {
    const { x, y } = touchDeltaRef.current;
    resetTouch();

    if (Math.abs(x) < SWIPE_THRESHOLD_PX) return;
    if (Math.abs(x) <= Math.abs(y) * HORIZONTAL_SWIPE_RATIO) return;

    if (x < 0) {
      if (!isViewingCurrentWeek) {
        shiftWeek('next');
      }
      return;
    }

    shiftWeek('prev');
  };

  return (
    <div
      className="pb-24 pt-4 px-4 max-w-2xl mx-auto w-full"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={resetTouch}
      style={{ touchAction: 'pan-y' }}
    >
      <div className="flex items-center justify-between mb-6 bg-card p-2 rounded-xl border border-slate-700/50 sticky top-0 z-20 backdrop-blur-md bg-opacity-90 shadow-lg">
        <button onClick={() => shiftWeek('prev')} className="p-3 hover:bg-slate-700 rounded-lg text-slate-400 transition-colors">
          <CalendarDays size={20} />
        </button>
        <div className="text-center">
          <p className="text-xs text-slate-500 font-bold uppercase tracking-widest">Weekly Overview</p>
          <p className="text-white font-semibold">
            {selectedWeekStart.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} - {' '}
            {new Date(selectedWeekStart.getTime() + 6 * 86400000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </p>
        </div>
        <button
          onClick={() => shiftWeek('next')}
          className="p-3 hover:bg-slate-700 rounded-lg text-slate-400 transition-colors disabled:opacity-30"
          disabled={isViewingCurrentWeek}
        >
          <CalendarDays size={20} />
        </button>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-2 rounded-xl border border-slate-700/50 bg-card p-1">
        <button
          onClick={() => setReportPage('weekly')}
          className={`rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${
            reportPage === 'weekly' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Weekly Summary
        </button>
        <button
          onClick={() => setReportPage('ai')}
          className={`rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${
            reportPage === 'ai' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          AI Coach Report
        </button>
      </div>

      {reportPage === 'weekly' ? (
        <>
          <div className="grid grid-cols-2 gap-4 mb-8">
            <div className="bg-card p-5 rounded-2xl border border-slate-700/50 relative overflow-hidden group">
              <div className="absolute right-0 top-0 p-4 opacity-5 group-hover:opacity-10 transition-opacity">
                <TrendingUp size={64} />
              </div>
              <div className="flex items-center gap-2 mb-2 text-slate-400">
                <TrendingUp size={16} />
                <span className="text-xs font-bold uppercase">Total Volume</span>
              </div>
              <p className="text-3xl font-bold text-white tracking-tight">{Math.round(totalVolume).toLocaleString()}</p>
              <p className="text-xs text-slate-500 mt-1">kg total</p>
            </div>
            <div className="bg-card p-5 rounded-2xl border border-slate-700/50 relative overflow-hidden group">
              <div className="absolute right-0 top-0 p-4 opacity-5 group-hover:opacity-10 transition-opacity">
                <Dumbbell size={64} />
              </div>
              <div className="flex items-center gap-2 mb-2 text-slate-400">
                <Dumbbell size={16} />
                <span className="text-xs font-bold uppercase">Total Sets</span>
              </div>
              <p className="text-3xl font-bold text-primary tracking-tight">{totalSets}</p>
              <p className="text-xs text-slate-500 mt-1">Sets completed</p>
            </div>
          </div>

          <div className="bg-card rounded-2xl border border-slate-700/50 mb-8 overflow-hidden shadow-lg">
            <div className="p-5 border-b border-slate-800 flex justify-between items-center bg-slate-800/30">
              <h3 className="text-white font-bold flex items-center gap-2">
                <Table2 size={18} className="text-primary" />
                Training Statistics
              </h3>
            </div>

            <div className="divide-y divide-slate-800">
              {groupedStats.length > 0 ? (
                groupedStats.map((exercise) => (
                  <div key={exercise.fullName} className="p-5 hover:bg-slate-800/20 transition-colors">
                    <div className="flex justify-between items-end gap-3 mb-3">
                      <div className="min-w-0">
                        {exercise.equipmentLabel && (
                          <p className="text-xs font-semibold text-primary mb-0.5">{exercise.equipmentLabel}</p>
                        )}
                        <h4 className="text-lg font-bold text-slate-200">{exercise.name}</h4>
                      </div>
                      <span className="text-xs text-slate-500 font-mono shrink-0 mb-1">Vol: {Math.round(exercise.totalVolumeKg).toLocaleString()} kg</span>
                    </div>

                    <div className="space-y-2">
                      {exercise.weights.map((w, wIdx) => (
                        <div key={wIdx} className="flex items-center justify-between group">
                          <div className="flex items-center gap-3 w-full">
                            <div className="bg-slate-800 border border-slate-700 text-primary font-bold px-3 py-1 rounded-md min-w-[80px] text-center text-sm shadow-sm">
                              {w.weightKg} <span className="text-[10px] font-normal text-slate-500">kg total</span>
                            </div>
                            <div className="h-[1px] bg-slate-800 flex-1"></div>
                            <div className="text-white font-mono font-medium flex items-center gap-1">
                              <span className="text-lg">{w.reps}</span>
                              <span className="text-xs text-slate-500">total reps</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-8 text-center text-slate-500 text-sm">
                  No workout data for this week.
                </div>
              )}
            </div>
          </div>

          <div className="bg-card p-6 rounded-2xl border border-slate-700/50 mb-8 h-64 shadow-lg">
            <h3 className="text-slate-300 text-sm font-semibold mb-6">Daily Frequency</h3>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dailyChartData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#334155" opacity={0.5} />
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#64748b', fontSize: 12 }}
                  dy={10}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(255,255,255,0.05)' }}
                  contentStyle={{ backgroundColor: '#1e293b', borderColor: '#334155', borderRadius: '8px', color: '#f8fafc' }}
                />
                <Bar dataKey="sets" radius={[4, 4, 0, 0]} barSize={30} fill="#3b82f6" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      ) : (
        <>
          {isMonday && isAfterNoon && isViewingPreviousWeek && (
            <div className="mb-6 bg-gradient-to-r from-indigo-500/20 to-purple-500/20 border border-indigo-500/50 p-4 rounded-xl flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Sun className="text-yellow-400" size={24} />
                <div>
                  <h3 className="text-indigo-200 font-semibold">
                    Monday Noon Check-in
                  </h3>
                  <p className="text-indigo-300/70 text-sm">
                    Time to review last week&apos;s complete stats.
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="bg-gradient-to-b from-slate-800 to-slate-900 rounded-2xl p-6 border border-slate-700 relative overflow-hidden transition-all duration-300">
            <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 blur-[50px] rounded-full"></div>

            <div className="mb-4 text-xs text-slate-400 relative z-10">
              Analysis range: {analysisWindow.start.toLocaleDateString()} - {analysisEndDate.toLocaleDateString()}
            </div>

            <div className="flex items-center justify-between mb-4 relative z-10">
              <div className="flex items-center gap-2">
                <Sparkles className="text-yellow-400" size={20} />
                <h3 className="text-white font-bold text-lg">AI Coach Report</h3>
              </div>
              {analysisWindow.exercises.length > 0 && (
                <Button
                  size="sm"
                  onClick={() => setShowLanguagePicker(true)}
                  disabled={loading}
                  className="bg-indigo-600 hover:bg-indigo-700 text-xs px-3 shadow-indigo-500/20"
                >
                  {loading ? <Loader2 className="animate-spin" size={14} /> : aiReport ? 'Regenerate Analysis' : 'Generate Analysis'}
                </Button>
              )}
            </div>

            <div className="relative z-10 min-h-[100px]">
              {aiError && !loading && (
                <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 animate-in fade-in">
                  <AlertTriangle className="text-red-400 shrink-0 mt-0.5" size={16} />
                  <div className="flex-1">
                    <p className="text-sm text-red-200">{aiError}</p>
                    {aiReport && (
                      <p className="text-xs text-red-300/70 mt-1">
                        Showing the previously generated report below.
                      </p>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleGenerateReport(lastLanguage)}
                      className="mt-2 text-xs px-3"
                    >
                      <RotateCcw size={14} />
                      Retry
                    </Button>
                  </div>
                </div>
              )}

              {loading ? (
                <div className="space-y-3 animate-pulse">
                  <div className="h-4 bg-slate-700 rounded w-3/4"></div>
                  <div className="h-4 bg-slate-700 rounded w-full"></div>
                  <div className="h-4 bg-slate-700 rounded w-5/6"></div>
                </div>
              ) : aiReport ? (
                <div className="prose prose-invert prose-sm max-w-none text-slate-300 leading-relaxed prose-headings:text-white prose-strong:text-white prose-table:block prose-table:overflow-x-auto">
                  {/* AI responses arrive as Markdown; render it instead of showing raw symbols. */}
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{aiReport}</ReactMarkdown>
                </div>
              ) : aiError ? null : analysisWindow.exercises.length === 0 ? (
                <p className="text-slate-500 text-sm italic">
                  No data available for the selected analysis range.
                </p>
              ) : (
                <p className="text-slate-400 text-sm">
                  Tap &quot;Generate Analysis&quot; to get your coach insights for this selected week context.
                </p>
              )}
            </div>
          </div>
        </>
      )}

      {showLanguagePicker && (
        <div
          className="fixed inset-0 z-[130] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
          onClick={() => setShowLanguagePicker(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-700 bg-card p-5 shadow-2xl animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-bold text-white mb-2">
              報告語言 Report Language
            </h3>
            <p className="text-sm text-slate-300 mb-5">
              請選擇 AI 報告的語言。<br />
              Choose the language for the AI report.
            </p>
            <div className="grid grid-cols-2 gap-2 mb-3">
              <Button onClick={() => handleGenerateReport('zh')}>
                中文
              </Button>
              <Button onClick={() => handleGenerateReport('en')}>
                English
              </Button>
            </div>
            <Button
              variant="secondary"
              onClick={() => setShowLanguagePicker(false)}
              className="w-full"
            >
              取消 Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
