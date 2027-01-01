import React from 'react';
import type { SegmentTiming } from '../../types/speed';

/** Outside this range stretched speech starts to sound artificial. */
const isStrong = (factor: number) => factor < 0.8 || factor > 1.25;

/** Duration and words per minute of a segment, with the change applied to them. */
export const SegmentTimingLabel: React.FC<{ timing?: SegmentTiming }> = ({ timing }) => {
    if (!timing || timing.natural_wpm === null) return null;
    const changed = timing.factor !== 1;
    const warning = timing.limited
        ? 'Target out of reach: regenerate or shorten the text'
        : isStrong(timing.factor) ? 'Strong change: it may sound artificial' : null;
    return (
        <p className={`text-[11px] font-mono ${warning ? 'text-amber-300' : 'text-slate-500'}`}>
            {(timing.duration_ms / 1000).toFixed(1)}s • {timing.natural_wpm}
            {changed && ` → ${timing.wpm}`} wpm{changed && ` (×${timing.factor.toFixed(2)})`}
            {warning && ` • ${warning}`}
        </p>
    );
};
