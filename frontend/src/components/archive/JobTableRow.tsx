import { memo } from 'react';
import { Download, Copy, Trash2, Music } from 'lucide-react';
import type { Job } from '../../hooks/useJobArchive';
import { API_BASE_URL } from '../../services/apiClient';
import { AudioWaveformPlayer } from '../ui/AudioWaveformPlayer';

interface JobTableRowProps {
    job: Job;
    isExpanded: boolean;
    onToggleExpand: () => void;
    onDelete: (id: number) => void;
    onLoad: (job: Job) => void;
    onDownloadSrt: (job: Job) => void;
}

function formatDateTime(isoString: string): string {
    const date = new Date(isoString);
    return date.toLocaleString();
}

function formatTime(ms: number): string {
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

const getStatusColor = (status: string) => {
    switch (status) {
        case 'draft':
            return 'bg-slate-500/20 text-slate-400 border-slate-500/30';
        case 'processing':
            return 'bg-blue-500/20 text-blue-400 border-blue-500/30';
        case 'completed':
            return 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30';
        case 'failed':
            return 'bg-red-500/20 text-red-400 border-red-500/30';
        default:
            return 'bg-slate-500/20 text-slate-400 border-slate-500/30';
    }
};

export const JobTableRow = memo(({
    job,
    isExpanded,
    onToggleExpand,
    onDelete,
    onLoad,
    onDownloadSrt
}: JobTableRowProps) => {
    const isTranslated = job.modified_segments?.some(s => s.is_translated) ||
                         job.subtitle_segments?.some(s => s.is_translated) ||
                         job.notes?.toLowerCase().includes('translation');

    const hasAudio = job.modified_segments?.some(s => s.audioUrl?.startsWith('data:audio/') || s.audioUrl?.startsWith('data/audio-rendering/')) ||
                     job.subtitle_segments?.some(s => s.audioUrl?.startsWith('data:audio/') || s.audioUrl?.startsWith('data/audio-rendering/'));

    // A rebuilt final file keeps its name: the version avoids a cached copy.
    const audioUrl = job.audio_url && `${job.audio_url.startsWith('http') ? '' : API_BASE_URL}${job.audio_url}?v=${encodeURIComponent(job.updated_at)}`;

    return (
        <div className="bg-slate-800/40 border border-slate-700/30 rounded-lg overflow-hidden">
            {/* Job Header */}
            <div
                className="p-3 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-800/60 transition"
                onClick={onToggleExpand}
            >
                <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span className={`inline-block px-1.5 py-0.5 text-[10px] font-bold rounded border ${getStatusColor(job.status)}`}>
                            {job.status.toUpperCase()}
                        </span>
                        {hasAudio && (
                             <span className="bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-bold rounded flex items-center gap-1 shadow-[0_0_10px_rgba(16,185,129,0.1)]">
                                <Music size={10} /> AUDIO SAVED
                             </span>
                        )}
                        {isTranslated && (
                             <span className="bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 px-1.5 py-0.5 text-[10px] font-bold rounded">
                                TRANSLATED
                             </span>
                        )}
                        {job.group_by_punctuation && (
                             <span className="bg-amber-500/20 text-amber-400 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-bold rounded">
                                GROUPED
                             </span>
                        )}
                        <span className="text-xs font-mono text-slate-400">
                            #{job.id}
                        </span>
                    </div>
                    <p className="text-sm text-slate-200 font-medium truncate" title={job.original_filename}>
                        {job.original_filename}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                        {job.voice_name} • {job.model_name} • {formatDateTime(job.created_at)}
                    </p>
                </div>

                <div className="flex items-center flex-shrink-0">
                    {audioUrl && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                const a = document.createElement('a');
                                a.href = audioUrl;
                                const ext = audioUrl.split('.').pop()?.split('?')[0] || 'mp3';
                                a.download = `job_${job.id}.${ext}`;
                                a.target = '_blank';
                                document.body.appendChild(a);
                                a.click();
                                document.body.removeChild(a);
                            }}
                            title="Download audio"
                            className="p-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-700/50 rounded-lg transition"
                        >
                            <Download size={16} />
                        </button>
                    )}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            onDownloadSrt(job);
                        }}
                        title={isTranslated ? "Download Translated SRT" : "Download SRT"}
                        className="p-1.5 text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/20 rounded-lg transition"
                    >
                        <Download size={16} />
                    </button>
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            onLoad(job);
                        }}
                        title="Load this job"
                        className="p-1.5 text-indigo-400 hover:text-indigo-300 hover:bg-indigo-500/20 rounded-lg transition"
                    >
                        <Copy size={16} />
                    </button>
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            onDelete(job.id);
                        }}
                        title="Delete job"
                        className="p-1.5 text-red-400 hover:text-red-300 hover:bg-red-500/20 rounded-lg transition"
                    >
                        <Trash2 size={16} />
                    </button>
                </div>
            </div>

            {/* Expanded Details */}
            {isExpanded && (
                <div className="border-t border-slate-700/30 bg-slate-900/30 p-4 space-y-4">
                    {job.notes && (
                        <div>
                            <p className="text-xs text-slate-500 mb-2">Notes</p>
                            <p className="text-sm text-slate-300 bg-slate-900/50 p-2 rounded">
                                {job.notes}
                            </p>
                        </div>
                    )}

                    <div>
                        <p className="text-xs text-slate-500 mb-2">
                            Modified Segments {job.modified_segments ? `(${job.modified_segments.length})` : ''}
                        </p>
                        <div className="max-h-[200px] overflow-auto space-y-2">
                            {job.modified_segments ? (
                                <>
                                    {job.modified_segments.slice(0, 5).map((seg) => (
                                        <div key={seg.index} className="bg-slate-800/60 p-2 rounded text-xs">
                                            <p className="text-slate-400 font-mono">
                                                [{seg.index}] ({formatTime(seg.start_ms)} → {formatTime(seg.end_ms)})
                                            </p>
                                            <p className="text-slate-300 mt-1">{seg.text}</p>
                                        </div>
                                    ))}
                                    {job.modified_segments.length > 5 && (
                                        <p className="text-slate-500 text-xs italic">
                                            ... and {job.modified_segments.length - 5} more
                                        </p>
                                    )}
                                </>
                            ) : (
                                <div className="p-4 border border-dashed border-slate-700 rounded text-center">
                                    <p className="text-slate-500 text-xs italic mb-2">
                                        Segments details are not loaded in the list view to improve performance.
                                    </p>
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onLoad(job);
                                        }}
                                        className="text-[10px] px-3 py-1.5 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 rounded-md border border-indigo-500/30 transition-colors uppercase font-bold tracking-wider"
                                    >
                                        Load into Editor to see all
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>

                    {audioUrl && (
                        <div>
                            <p className="text-xs text-slate-500 mb-2">Preview Audio</p>
                            <AudioWaveformPlayer 
                                audioUrl={audioUrl}
                                showDownload={true}
                                downloadFilename={`job_${job.id}`}
                                barColor="#6366f1"
                            />
                        </div>
                    )}
                </div>
            )}
        </div>
    );
});

JobTableRow.displayName = 'JobTableRow';
