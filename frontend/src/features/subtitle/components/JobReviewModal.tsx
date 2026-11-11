import React, { useState, useMemo, useRef, useEffect } from 'react';
import { X, CheckCircle2, Download, Loader2, Music, FileText, AlertCircle, RefreshCw, Scissors } from 'lucide-react';
import { AudioWaveformPlayer } from '../../../components/ui/AudioWaveformPlayer';
import { AudioTrimmer } from '../../../components/ui/AudioTrimmer';
import { useSubtitleContext } from '../context/SubtitleContext';
import { useGlobalContext } from '../../../context/GlobalContext';
import type { SubtitleSegment } from '../context/SubtitleContext';
import { ttsApi } from '../../../services/ttsApi';
import { API_BASE_URL } from '../../../services/apiClient';
import { serializeAudioUrl, filePathToHttpUrl } from '../../../utils/audio';

interface JobReviewModalProps {
    isOpen: boolean;
    onClose: () => void;
    jobId: number | null;
    jobName: string;
    segments: SubtitleSegment[];
}

export const JobReviewModal: React.FC<JobReviewModalProps> = ({ 
    isOpen, 
    onClose, 
    jobId, 
    jobName,
    segments 
}) => {
    const [isFinalizing, setIsFinalizing] = useState(false);
    const [regeneratingIds, setRegeneratingIds] = useState<Record<number, boolean>>({});
    const [trimmingId, setTrimmingId] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [currentPage, setCurrentPage] = useState(1);
    const [filterGenerated, setFilterGenerated] = useState(true);
    const itemsPerPage = 10;
    
    const [isRebuilding, setIsRebuilding] = useState(false);
    const rebuildSeqRef = useRef(0);

    const {
        setSubtitleSegments, updateJob, selectedVoiceId, selectedModel, selectedLanguage,
        setCurrentAudioUrl, voiceDescription,
    } = useSubtitleContext();
    const { audioUrl: finalAudioUrl, setAudioUrl } = useGlobalContext();

    // Latest segments, updated synchronously on every local edit. Concurrent
    // regenerations patch this instead of the (possibly stale) `segments` prop,
    // so one edit can never overwrite another.
    const latestSegmentsRef = useRef<SubtitleSegment[]>(segments);
    useEffect(() => {
        latestSegmentsRef.current = segments;
    }, [segments]);

    // Serializes "save to DB + rebuild final file" so writes reach the backend
    // in order and the final file always reflects the last saved state.
    const persistChainRef = useRef<Promise<void>>(Promise.resolve());

    const applySegmentPatch = (index: number, patch: Partial<SubtitleSegment>) => {
        const next = latestSegmentsRef.current.map(s => (s.index === index ? { ...s, ...patch } : s));
        latestSegmentsRef.current = next;
        setSubtitleSegments(next);
    };

    /**
     * Rebuilds the final voiceover from the segments saved in the DB, so the
     * result player/download reflects regenerated or trimmed segments.
     * Only the latest request updates the UI.
     */
    const rebuildFinalAudio = async (id: number) => {
        const seq = ++rebuildSeqRef.current;
        const format: 'mp3' | 'wav' = finalAudioUrl?.split('?')[0].toLowerCase().endsWith('.wav') ? 'wav' : 'mp3';
        setIsRebuilding(true);
        try {
            const { audio_url } = await ttsApi.rebuildFinalAudio(id, format);
            if (seq !== rebuildSeqRef.current) return;
            // Cache-busting query: the file name is stable, so the player must see a new src.
            const url = `${API_BASE_URL}${audio_url}?v=${Date.now()}`;
            setAudioUrl(url);
            setCurrentAudioUrl(url);
        } catch (e: unknown) {
            if (seq !== rebuildSeqRef.current) return;
            setError(`Segment saved, but rebuilding the final voiceover failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            if (seq === rebuildSeqRef.current) setIsRebuilding(false);
        }
    };

    /**
     * Queues a DB save of the latest segments, then a final-file rebuild.
     * Resolves once the save is done (rejects if it fails); the rebuild keeps
     * running in the queue and reports its own status/errors.
     */
    const persistAndRebuild = (): Promise<void> => {
        if (!jobId) return Promise.resolve();
        const id = jobId;
        const saved = persistChainRef.current.then(async () => {
            const dbSegments = latestSegmentsRef.current.map(s => ({
                ...s,
                audioUrl: serializeAudioUrl(s.audioUrl),
            }));
            await updateJob(id, { modified_segments: dbSegments });
        });
        persistChainRef.current = saved.then(() => rebuildFinalAudio(id)).catch(() => undefined);
        return saved;
    };

    const audioUrlMap = useMemo(() => {
        const map: Record<number, string | undefined> = {};
        segments.forEach(seg => {
            if (seg.audioUrl && (
                seg.audioUrl.startsWith('data:audio/') ||
                seg.audioUrl.startsWith('blob:') ||
                seg.audioUrl.startsWith('http://') ||
                seg.audioUrl.startsWith('https://')
            )) {
                map[seg.index] = seg.audioUrl;
            }
        });
        return map;
    }, [segments]);

    if (!isOpen) return null;

    const handleTrimmed = async (index: number, newB64: string) => {
        applySegmentPatch(index, { audioUrl: `data:audio/wav;base64,${newB64}` });
        setTrimmingId(null);
        try {
            await persistAndRebuild();
        } catch (e: unknown) {
            setError(`Failed to save trimmed segment #${index}: ${e instanceof Error ? e.message : String(e)}`);
        }
    };

    // Filter segments based on toggle
    const filteredSegments = filterGenerated 
        ? segments.filter(s => s.audioUrl || s.audioBase64)
        : segments;

    // Calculate pagination
    const totalPages = Math.max(1, Math.ceil(filteredSegments.length / itemsPerPage));
    const paginatedSegments = filteredSegments.slice(
        (currentPage - 1) * itemsPerPage, 
        currentPage * itemsPerPage
    );

    // Reset page if filter changes
    const handleToggleFilter = () => {
        setFilterGenerated(!filterGenerated);
        setCurrentPage(1);
    };

    const getActiveAudioUrl = (seg: SubtitleSegment) => audioUrlMap[seg.index];

    const handleRegenerate = async (seg: SubtitleSegment) => {
        // Use segment specific settings if available, else fallback to current context
        const voiceId = seg.voice_id || selectedVoiceId;
        const modelName = seg.model_name || selectedModel;
        const lang = seg.language || selectedLanguage;
        const description = (seg.voice_description || voiceDescription || '').trim();

        if (!voiceId) {
            setError("Cannot regenerate: No voice selected.");
            return;
        }

        setRegeneratingIds(prev => ({ ...prev, [seg.index]: true }));
        setError(null);

        try {
            const fd = new FormData();
            fd.append('text', seg.text);
            fd.append('voice_id', voiceId);
            fd.append('model_name', modelName);
            fd.append('language', lang);
            if (description) {
                fd.append('voice_description', description);
            }
            if (jobId !== null) {
                fd.append('job_id', String(jobId));
                fd.append('segment_index', String(seg.index));
                fd.append('original_filename', jobName);
            }

            const data = await ttsApi.generateSegment(fd);

            // Prefer file path (stored on disk); fall back to base64 for immediate playback
            const newAudioUrl = data.audio_path
                ? `${filePathToHttpUrl(data.audio_path, API_BASE_URL)}?v=${Date.now()}`
                : `data:audio/wav;base64,${data.audio_base64}`;

            applySegmentPatch(seg.index, {
                audioUrl: newAudioUrl,
                voice_id: voiceId,
                model_name: modelName,
                voice_description: description || null,
                language: lang,
            });

            await persistAndRebuild();

        } catch (e: unknown) {
            console.error("Regeneration error:", e);
            setError(`Failed to regenerate segment #${seg.index}: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            setRegeneratingIds(prev => ({ ...prev, [seg.index]: false }));
        }
    };

    const handleFinalize = async () => {

        if (!jobId) return;
        
        setIsFinalizing(true);
        setError(null);
        
        try {
            // Make sure pending segment edits are saved before assembling.
            await persistChainRef.current;
            const response = await ttsApi.finalizeJob(jobId, 'mp3');

            if (!response.ok) {
                const errData = await response.json().catch(() => ({})) as { detail?: string };
                throw new Error(errData.detail || "Finalization failed");
            }
            
            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `final_voiceover_${jobId}.mp3`;
            a.target = '_blank';
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);
            
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "An error occurred during finalization");
        } finally {
            setIsFinalizing(false);
        }
    };

    return (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-xl animate-fade-in">
            <div className="bg-slate-900 border border-slate-700/50 rounded-[2.5rem] w-full max-w-4xl max-h-[90vh] shadow-2xl overflow-hidden flex flex-col text-slate-100 border-indigo-500/20">
                
                {/* Header */}
                <div className="px-8 py-6 border-b border-slate-800 flex justify-between items-center bg-slate-900/50">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-indigo-500/10 rounded-2xl border border-indigo-500/20">
                            <CheckCircle2 className="text-indigo-400" size={24} />
                        </div>
                        <div>
                            <h2 className="text-xl font-bold tracking-tight">Review & Finalize</h2>
                            <p className="text-sm text-slate-400 flex items-center gap-2">
                                <FileText size={14} /> {jobName} (Job #{jobId})
                            </p>
                        </div>
                    </div>
                    
                    <div className="flex items-center gap-3">
                        <button
                            onClick={handleToggleFilter}
                            className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase transition-all border ${
                                filterGenerated 
                                ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-300' 
                                : 'bg-slate-800 border-slate-700 text-slate-500'
                            }`}
                        >
                            {filterGenerated ? 'Showing: Generated Only' : 'Showing: All Segments'}
                        </button>
                        <button 
                            onClick={onClose} 
                            className="p-2.5 hover:bg-slate-800 rounded-full text-slate-400 transition-all border border-transparent hover:border-slate-700"
                        >
                            <X size={20} />
                        </button>
                    </div>
                </div>

                {/* Content: Scrollable list of segments */}
                <div className="flex-1 overflow-y-auto p-8 space-y-6 custom-scrollbar bg-slate-950/30">
                    <div className="flex items-center justify-between mb-2">
                        <div className="bg-indigo-500/5 border border-indigo-500/10 rounded-2xl p-4 flex-1 mr-4">
                            <p className="text-xs text-indigo-300 leading-relaxed">
                                Review segments below. Total segments in this view: <span className="font-bold">{filteredSegments.length}</span>
                            </p>
                        </div>
                        
                        {/* Pagination Controls Top */}
                        {totalPages > 1 && (
                            <div className="flex items-center gap-2 bg-slate-800/50 p-2 rounded-xl border border-slate-700/50">
                                <button 
                                    disabled={currentPage === 1}
                                    onClick={() => setCurrentPage(prev => prev - 1)}
                                    className="p-1.5 hover:bg-slate-700 disabled:opacity-30 rounded-lg transition"
                                >
                                    <Music size={16} className="rotate-180" />
                                </button>
                                <span className="text-[10px] font-bold font-mono px-2">
                                    {currentPage} / {totalPages}
                                </span>
                                <button 
                                    disabled={currentPage === totalPages}
                                    onClick={() => setCurrentPage(prev => prev + 1)}
                                    className="p-1.5 hover:bg-slate-700 disabled:opacity-30 rounded-lg transition"
                                >
                                    <Music size={16} />
                                </button>
                            </div>
                        )}
                    </div>

                    {paginatedSegments.map((seg) => (
                        <div 
                            key={seg.index} 
                            className="bg-slate-900/80 border border-slate-800 hover:border-indigo-500/30 rounded-2xl p-5 transition-all group shadow-sm flex flex-col gap-4"
                        >
                            {/* Segment Info (Top) */}
                            <div className="w-full space-y-2">
                                <div className="flex items-center gap-2">
                                    <span className="px-2 py-0.5 bg-slate-800 text-slate-400 text-[10px] font-bold rounded uppercase tracking-wider">
                                        #{seg.index}
                                    </span>
                                    <span className="text-[10px] font-mono text-slate-500">
                                        {Math.floor(seg.start_ms / 1000)}s → {Math.floor(seg.end_ms / 1000)}s
                                    </span>
                                    {(seg.voice_id || seg.model_name) && (
                                        <span className="text-[10px] text-indigo-400/70 border border-indigo-500/20 px-2 py-0.5 rounded-full ml-auto">
                                            {seg.model_name || 'TTS'} • {seg.voice_id?.split('-').pop() || 'Voice'}
                                        </span>
                                    )}
                                </div>
                                <p className="text-sm font-medium text-slate-300 leading-snug italic">
                                    "{seg.text}"
                                </p>
                            </div>

                            {/* Audio Player & Actions (Bottom) */}
                            <div className="flex items-center gap-4 w-full">
                                <div className="flex-1">
                                    {getActiveAudioUrl(seg) ? (
                                        <AudioWaveformPlayer 
                                            audioUrl={getActiveAudioUrl(seg)!} 
                                            height={36}
                                            barColor="#818cf8"
                                        />
                                    ) : (
                                        <div className="h-12 bg-slate-950/50 rounded-xl border border-dashed border-slate-800 flex items-center justify-center gap-2 text-slate-600">
                                            <AlertCircle size={14} />
                                            <span className="text-[10px] uppercase font-bold tracking-wider">No Audio Generated</span>
                                        </div>
                                    )}
                                </div>
                                <button
                                    onClick={() => handleRegenerate(seg)}
                                    disabled={regeneratingIds[seg.index]}
                                    className="shrink-0 p-3 bg-slate-800 hover:bg-indigo-600/20 text-slate-400 hover:text-indigo-400 border border-slate-700 hover:border-indigo-500/30 rounded-xl transition-all flex items-center justify-center disabled:opacity-50"
                                    title="Regenerate this segment"
                                >
                                    {regeneratingIds[seg.index] ? (
                                        <Loader2 size={18} className="animate-spin" />
                                    ) : (
                                        <RefreshCw size={18} />
                                    )}
                                </button>
                                
                                <button
                                    onClick={() => setTrimmingId(trimmingId === seg.index ? null : seg.index)}
                                    disabled={!getActiveAudioUrl(seg)}
                                    className={`shrink-0 p-3 rounded-xl transition-all flex items-center justify-center border ${
                                        trimmingId === seg.index 
                                        ? 'bg-indigo-600 text-white border-indigo-400 shadow-lg shadow-indigo-500/20' 
                                        : 'bg-slate-800 hover:bg-slate-700 text-slate-400 border-slate-700 hover:border-slate-600'
                                    }`}
                                    title="Trim this segment"
                                >
                                    <Scissors size={18} />
                                </button>
                            </div>

                            {/* Trimmer Area (Conditional) */}
                            {trimmingId === seg.index && getActiveAudioUrl(seg) && (
                                <div className="p-4 bg-slate-950/50 rounded-2xl border border-indigo-500/20 animate-fade-in">
                                    <AudioTrimmer 
                                        audioUrl={getActiveAudioUrl(seg)!} 
                                        onTrimmed={(b64) => handleTrimmed(seg.index, b64)}
                                        onCancel={() => setTrimmingId(null)}
                                    />
                                </div>
                            )}
                        </div>
                    ))}

                    {/* Pagination Controls Bottom */}
                    {totalPages > 1 && (
                        <div className="flex justify-center items-center gap-4 pt-4">
                            <button 
                                disabled={currentPage === 1}
                                onClick={() => {
                                    setCurrentPage(prev => prev - 1);
                                    document.querySelector('.overflow-y-auto')?.scrollTo(0, 0);
                                }}
                                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 rounded-xl transition text-xs font-bold"
                            >
                                Previous Page
                            </button>
                            <span className="text-xs font-bold font-mono">
                                Page {currentPage} of {totalPages}
                            </span>
                            <button 
                                disabled={currentPage === totalPages}
                                onClick={() => {
                                    setCurrentPage(prev => prev + 1);
                                    document.querySelector('.overflow-y-auto')?.scrollTo(0, 0);
                                }}
                                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 rounded-xl transition text-xs font-bold"
                            >
                                Next Page
                            </button>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="px-8 py-6 bg-slate-900/80 border-t border-slate-800 flex flex-col gap-4">
                    <div role="status" aria-live="polite" className="text-xs text-indigo-300">
                        {isRebuilding && (
                            <span className="flex items-center gap-2">
                                <Loader2 size={14} className="animate-spin" />
                                Updating the final voiceover with your changes...
                            </span>
                        )}
                    </div>
                    {error && (
                        <div className="flex items-center gap-2 text-rose-400 text-xs bg-rose-500/5 border border-rose-500/20 p-3 rounded-xl animate-shake">
                            <AlertCircle size={14} />
                            <span>{error}</span>
                        </div>
                    )}
                    
                    <div className="flex gap-3">
                        <button 
                            onClick={onClose}
                            className="flex-1 py-4 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-2xl text-sm font-bold transition-all border border-slate-700/50"
                        >
                            Back to Editor
                        </button>
                        <button 
                            onClick={handleFinalize}
                            disabled={isFinalizing || segments.length === 0}
                            className={`flex-[2] py-4 rounded-2xl text-sm font-bold transition-all flex items-center justify-center gap-3 shadow-xl ${
                                isFinalizing 
                                ? 'bg-indigo-600/50 cursor-not-allowed text-white/50' 
                                : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-600/20'
                            }`}
                        >
                            {isFinalizing ? (
                                <>
                                    <Loader2 size={20} className="animate-spin" />
                                    <span>Assembling Audio...</span>
                                </>
                            ) : (
                                <>
                                    <Download size={20} />
                                    <span>Download Final Voiceover</span>
                                </>
                            )}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
