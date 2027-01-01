import React, { useState } from 'react';
import { Gauge } from 'lucide-react';
import { DEFAULT_WPM, MAX_WPM, MIN_WPM } from '../../types/speed';
import type { SpeechSpeed } from '../../types/speed';

interface SpeedControlProps {
    label: string;
    value: SpeechSpeed | null | undefined;
    onChange: (speed: SpeechSpeed | null) => void;
    /** Offers "use general" (null), for a single segment. */
    allowInherit?: boolean;
    /** Offers the subtitle time, for jobs with timing. */
    allowFit?: boolean;
    disabled?: boolean;
}

/** Selects natural speed, a words-per-minute target or the subtitle time. */
export const SpeedControl: React.FC<SpeedControlProps> = ({
    label, value, onChange, allowInherit = false, allowFit = false, disabled = false,
}) => {
    const mode = value?.mode ?? (allowInherit ? 'inherit' : 'natural');
    // Text being typed; null shows the saved value.
    const [draft, setDraft] = useState<string | null>(null);

    const handleMode = (next: string) => {
        setDraft(null);
        if (next === 'inherit') onChange(null);
        else if (next === 'wpm') onChange({ mode: 'wpm', wpm: value?.wpm ?? DEFAULT_WPM });
        else onChange({ mode: next as 'natural' | 'fit' });
    };

    const commit = () => {
        const typed = Number(draft);
        setDraft(null);
        if (!draft || !Number.isFinite(typed)) return;
        const wpm = Math.round(Math.min(MAX_WPM, Math.max(MIN_WPM, typed)));
        if (wpm !== value?.wpm) onChange({ mode: 'wpm', wpm });
    };

    return (
        <div className="flex items-center gap-2 text-xs text-slate-400">
            <Gauge size={14} className="shrink-0 text-indigo-400" />
            <select
                aria-label={label}
                value={mode}
                onChange={e => handleMode(e.target.value)}
                disabled={disabled}
                className="bg-slate-900/70 border border-slate-700 rounded-lg px-2 py-1.5 text-slate-300 outline-none focus:border-indigo-500 disabled:opacity-50"
            >
                {allowInherit && <option value="inherit">General speed</option>}
                <option value="natural">Natural speed</option>
                <option value="wpm">Words per minute</option>
                {allowFit && <option value="fit">Fit subtitle time</option>}
            </select>
            {mode === 'wpm' && (
                <label className="flex items-center gap-1">
                    <input
                        type="number"
                        aria-label={`${label} (words per minute)`}
                        min={MIN_WPM}
                        max={MAX_WPM}
                        step={5}
                        value={draft ?? value?.wpm ?? DEFAULT_WPM}
                        onChange={e => setDraft(e.target.value)}
                        onBlur={commit}
                        onKeyDown={e => { if (e.key === 'Enter') commit(); }}
                        disabled={disabled}
                        className="w-16 bg-slate-900/70 border border-slate-700 rounded-lg px-2 py-1.5 text-slate-300 outline-none focus:border-indigo-500 disabled:opacity-50"
                    />
                    wpm
                </label>
            )}
        </div>
    );
};
