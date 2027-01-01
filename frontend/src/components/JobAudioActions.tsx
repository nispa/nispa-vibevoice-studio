import React from 'react';
import { AlertTriangle, Loader2, Music, SearchCheck, VolumeX } from 'lucide-react';
import type { AudioIssues } from '../hooks/useJobAudioCheck';

interface JobAudioActionsProps {
    /** Saved job the audio belongs to; without one only the review is available. */
    jobId: number | null;
    audioCount: number;
    audioIssues: AudioIssues;
    isCheckingAudio: boolean;
    isProcessing: boolean;
    onCheck: (jobId: number, notify: boolean) => void;
    onReview: () => void;
    /** Keep the review available with no audio at all, to regenerate segments one by one. */
    alwaysReview?: boolean;
}

/** Audio status badges with the "check & recover" and "review" buttons of a job. */
export const JobAudioActions: React.FC<JobAudioActionsProps> = ({
    jobId, audioCount, audioIssues, isCheckingAudio, isProcessing, onCheck, onReview, alwaysReview = false,
}) => {
    const missing = audioIssues.missing.size;
    const silent = audioIssues.silent.size;
    return (
        <>
            {!isProcessing && (missing > 0 || silent > 0) && (
                <div role="status" className="flex items-center gap-2">
                    {missing > 0 && (
                        <span className="px-2 py-1 flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-300 text-xs font-bold">
                            <AlertTriangle size={12} /> {missing} missing
                        </span>
                    )}
                    {silent > 0 && (
                        <span className="px-2 py-1 flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-300 text-xs font-bold">
                            <VolumeX size={12} /> {silent} silent
                        </span>
                    )}
                </div>
            )}

            {jobId !== null && (
                <button
                    type="button"
                    onClick={() => onCheck(jobId, true)}
                    disabled={isProcessing || isCheckingAudio}
                    title="Check every segment and reconnect the audio files still on disk"
                    className="px-4 py-2 flex items-center gap-2 rounded-lg border bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 text-sm font-medium transition-all disabled:opacity-50"
                >
                    {isCheckingAudio ? <Loader2 size={18} className="animate-spin" /> : <SearchCheck size={18} />}
                    {isCheckingAudio ? 'Checking audio...' : 'Check & Recover Audio'}
                </button>
            )}

            {(audioCount > 0 || alwaysReview) && (
                <button
                    type="button"
                    onClick={onReview}
                    disabled={isProcessing}
                    className="px-6 py-2 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 border border-emerald-500/30 rounded-lg text-sm font-bold transition-all flex items-center gap-2 disabled:opacity-50"
                >
                    <Music size={18} />
                    Review Audio ({audioCount})
                </button>
            )}
        </>
    );
};
