import React from 'react';
import { Languages } from 'lucide-react';

interface FollowAccentPanelProps {
    checked: boolean;
    onChange: (followAccent: boolean) => void;
    disabled?: boolean;
}

/** Chooses whether the clone uses the transcript of the voice, and so follows its accent. */
export const FollowAccentPanel: React.FC<FollowAccentPanelProps> = ({ checked, onChange, disabled = false }) => (
    <label className="bg-slate-800/40 rounded-lg p-5 border border-slate-700/50 flex items-center justify-between gap-4 cursor-pointer">
        <span className="flex items-start gap-4 flex-1">
            <span className="p-3 bg-teal-500/10 rounded-full text-teal-400 h-12 w-12 flex items-center justify-center">
                <Languages size={22} />
            </span>
            <span>
                <span className="block font-medium text-slate-200">Follow Accent</span>
                <span className="block text-sm text-slate-400 mt-1">
                    On: uses the voice transcript, closer to the original. Off: ignores it, better when the text is in another language.
                </span>
            </span>
        </span>
        <input
            type="checkbox"
            role="switch"
            aria-label="Follow accent"
            checked={checked}
            onChange={e => onChange(e.target.checked)}
            disabled={disabled}
            className="h-5 w-5 shrink-0 accent-teal-500 disabled:opacity-50"
        />
    </label>
);
