import React from 'react';
import { Drama } from 'lucide-react';
import type { Direction } from '../../types/direction';

interface DirectionControlProps {
    /** Completes the accessible names, e.g. "segment 3". */
    target: string;
    value: Direction | null | undefined;
    onChange: (direction: Direction | null) => void;
    /** Choices of the model; empty when it does not understand directions. */
    emotions: string[];
    styles: string[];
    disabled?: boolean;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Chooses an emotion and a style. It is hidden for models without them, unless
 * the segment already has a direction: then it says so and lets the user clear it.
 */
export const DirectionControl: React.FC<DirectionControlProps> = ({
    target, value, onChange, emotions, styles, disabled = false,
}) => {
    const supported = emotions.length > 0 || styles.length > 0;
    const isSet = Boolean(value?.emotion || value?.style);
    if (!supported && !isSet) return null;

    const change = (patch: Direction) => {
        const next = { emotion: value?.emotion || null, style: value?.style || null, ...patch };
        onChange(next.emotion || next.style ? next : null);
    };

    const select = (name: 'emotion' | 'style', label: string, options: string[]) => {
        const current = value?.[name] ?? '';
        const shown = current && !options.includes(current) ? [current, ...options] : options;
        if (shown.length === 0) return null;
        return (
            <select
                aria-label={`${label} of ${target}`}
                value={current}
                onChange={e => change({ [name]: e.target.value || null })}
                disabled={disabled}
                className="bg-slate-900/70 border border-slate-700 rounded-lg px-2 py-1.5 text-slate-300 outline-none focus:border-indigo-500 disabled:opacity-50"
            >
                <option value="">No {name}</option>
                {shown.map(o => <option key={o} value={o}>{capitalize(o)}</option>)}
            </select>
        );
    };

    return (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <Drama size={14} className="shrink-0 text-fuchsia-400" />
            {select('emotion', 'Emotion', emotions)}
            {select('style', 'Style', styles)}
            {!supported && <span className="text-amber-300">Ignored by this model</span>}
        </div>
    );
};
