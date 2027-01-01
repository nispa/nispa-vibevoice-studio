import React from 'react';
import { Gauge } from 'lucide-react';
import { SpeedControl } from './SpeedControl';
import type { SpeechSpeed } from '../../types/speed';

interface GeneralSpeedPanelProps {
    value: SpeechSpeed | undefined;
    onChange: (speed: SpeechSpeed | null) => void;
    allowFit?: boolean;
    disabled?: boolean;
}

/** General speech speed, shown with the other generation settings. */
export const GeneralSpeedPanel: React.FC<GeneralSpeedPanelProps> = ({ value, onChange, allowFit, disabled }) => (
    <div className="bg-slate-800/40 rounded-lg p-5 border border-slate-700/50 flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-start gap-4 flex-1">
            <div className="p-3 bg-amber-500/10 rounded-full text-amber-400 h-12 w-12 flex items-center justify-center">
                <Gauge size={22} />
            </div>
            <div>
                <h4 className="font-medium text-slate-200">Speech Speed</h4>
                <p className="text-sm text-slate-400 mt-1">Each segment can have its own, in Review Audio.</p>
            </div>
        </div>
        <SpeedControl label="General speech speed" value={value} onChange={onChange} allowFit={allowFit} disabled={disabled} />
    </div>
);
