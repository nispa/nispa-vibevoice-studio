import React, { useState, useMemo, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, CheckCircle2, ChevronLeft, ChevronRight, Download, Loader2, FileText, AlertCircle, AlertTriangle, RefreshCw, Scissors, VolumeX } from 'lucide-react';
import { AudioWaveformPlayer } from '../../../components/ui/AudioWaveformPlayer';
import { AudioTrimmer } from '../../../components/ui/AudioTrimmer';
import { useSubtitleContext } from '../context/SubtitleContext';
import { useGlobalContext } from '../../../context/GlobalContext';
import type { SubtitleSegment } from '../context/SubtitleContext';
import { DirectionControl } from '../../../components/ui/DirectionControl';
import type { Direction } from '../../../types/direction';
import { SpeedControl } from '../../../components/ui/SpeedControl';
import { SegmentTimingLabel } from '../../../components/ui/SegmentTimingLabel';
import type { SegmentTiming, SpeechSpeed } from '../../../types/speed';
import type { AudioIssues } from '../../../hooks/useJobAudioCheck';
import { ttsApi } from '../../../services/ttsApi';
import { API_BASE_URL } from '../../../services/apiClient';
import { serializeSegmentAudio, filePathToHttpUrl } from '../../../utils/audio';

interface JobReviewModalProps {
    isOpen: boolean;
    onClose: () => void;
    jobId: number | null;
    jobName: string;
    segments: SubtitleSegment[];
}

/** Where the reviewed job lives: its state, its saves and the fallback voice settings. */
export interface JobReviewSource {
    setSegments: (segments: SubtitleSegment[]) => void;
    /** Must reject when the save fails. */
    saveSegments: (jobId: number, segments: unknown[]) => Promise<unknown>;
    voiceId: string;
    model: string;
    language: string;
    voiceDescription: string;
    followAccent: boolean;
    onFinalAudioUrl?: (url: string) => void;
    audioIssues: AudioIssues;
    checkJobAudio: (jobId: number) => Promise<void>;
    timings: ReadonlyMap<number, SegmentTiming>;
    speed: SpeechSpeed;
    changeSpeed: (speed: SpeechSpeed | null) => Promise<void>;
    isApplyingSpeed: boolean;
    /** Replaces the time range, for jobs without timing. */
    segmentLabel?: (segment: SubtitleSegment) => string;
}

/** Review of the job open in Subtitle Mode. */
export const JobReviewModal: React.FC<JobReviewModalProps> = (props) => {
    const ctx = useSubtitleContext();
    return (
        <JobReviewView
            {...props}
            source={{
                setSegments: ctx.setSubtitleSegments,
                saveSegments: async (id, modified_segments) => {
                    // updateJob reports a failed request with null.
                    if (await ctx.updateJob(id, { modified_segments }) === null) throw new Error('Job not saved');
                },
                voiceId: ctx.selectedVoiceId,
                model: ctx.selectedModel,
                language: ctx.selectedLanguage,
                voiceDescription: ctx.voiceDescription,
                followAccent: ctx.followAccent,
                onFinalAudioUrl: ctx.setCurrentAudioUrl,
                audioIssues: ctx.audioIssues,
                checkJobAudio: ctx.checkJobAudio,
                timings: ctx.timings,
                speed: ctx.speed,
                changeSpeed: ctx.changeSpeed,
                isApplyingSpeed: ctx.isApplyingSpeed,
            }}
        />
    );
};

/** Lists the segments of a job to listen to, regenerate, trim and export. */
export const JobReviewView: React.FC<JobReviewModalProps & { source: JobReviewSource }> = ({ 
    isOpen, 
    onClose, 
    jobId, 
    jobName,
    segments,
    source
}) => {
    const [isFinalizing, setIsFinalizing] = useState(false);
    const [regeneratingIds, setRegeneratingIds] = useState<Record<number, boolean>>({});
    const [trimmingId, setTrimmingId] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [requestedPage, setCurrentPage] = useState(1);
    const [onlyIssues, setOnlyIssues] = useState(false);
    const [filterGenerated, setFilterGenerated] = useState(true);
    const itemsPerPage = 10;
    
    const [isRebuilding, setIsRebuilding] = useState(false);
    const rebuildSeqRef = useRef(0);

    const {
        setSegments, saveSegments, voiceId: selectedVoiceId, model: selectedModel, language: selectedLanguage,
        onFinalAudioUrl, voiceDescription, followAccent, audioIssues, checkJobAudio, segmentLabel,
        timings, speed, changeSpeed, isApplyingSpeed,
    } = source;
    const { audioUrl: finalAudioUrl, setAudioUrl, models } = useGlobalContext();
    // Segments whose direction changed after their audio was generated.
    const [pendingDirections, setPendingDirections] = useState<ReadonlySet<number>>(new Set());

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

    // Job on screen: a result that arrives after switching job must not touch the new one.
    const currentJobIdRef = useRef<number | null>(jobId);
    useEffect(() => {
        currentJobIdRef.current = jobId;
        return () => { currentJobIdRef.current = null; };
    }, [jobId]);

    const applySegmentPatch = (index: number, patch: Partial<SubtitleSegment>) => {
        const next = latestSegmentsRef.current.map(s => (s.index === index ? { ...s, ...patch } : s));
        latestSegmentsRef.current = next;
        setSegments(next);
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
            onFinalAudioUrl?.(url);
        } catch (e: unknown) {
            if (seq !== rebuildSeqRef.current) return;
            setError(`Segment saved, but the final voiceover was not updated: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            if (seq === rebuildSeqRef.current) setIsRebuilding(false);
        }
    };

    /**
     * Queues a DB save of the latest segments, then a final-file rebuild unless
     * the audio did not change. Resolves once the save is done (rejects if it fails); the rebuild keeps
     * running in the queue and reports its own status/errors.
     */
    const persistAndRebuild = (rebuild = true): Promise<void> => {
        if (!jobId) return Promise.resolve();
        const id = jobId;
        const saved = persistChainRef.current.then(async () => {
            const dbSegments = latestSegmentsRef.current.map(s => ({
                ...s,
                audioUrl: serializeSegmentAudio(s),
                audioBase64: undefined,
            }));
            await saveSegments(id, dbSegments);
        });
        persistChainRef.current = saved.then(async () => {
            if (!rebuild) return;
            await checkJobAudio(id);
            await rebuildFinalAudio(id);
        }).catch(() => undefined);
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

    const handleSegmentSpeed = async (index: number, value: SpeechSpeed | null) => {
        applySegmentPatch(index, { speed: value });
        setError(null);
        try {
            await persistAndRebuild();
        } catch (e: unknown) {
            setError(`Failed to save the speed of segment #${index}: ${e instanceof Error ? e.message : String(e)}`);
        }
    };

    const handleSegmentDirection = async (index: number, direction: Direction | null) => {
        applySegmentPatch(index, { direction });
        setPendingDirections(prev => new Set(prev).add(index));
        setError(null);
        try {
            await persistAndRebuild(false);
        } catch (e: unknown) {
            setError(`Failed to save the direction of segment #${index}: ${e instanceof Error ? e.message : String(e)}`);
        }
    };

    const modelOf = (seg: SubtitleSegment) => models.find(m => m.id === (seg.model_name || selectedModel));

    const issueCount = audioIssues.missing.size + audioIssues.silent.size;
    // Once every problem is fixed, go back to the normal list.
    const showingIssues = onlyIssues && issueCount > 0;

    // Filter segments based on toggle
    const filteredSegments = showingIssues
        ? segments.filter(s => audioIssues.missing.has(s.index) || audioIssues.silent.has(s.index))
        : filterGenerated && segments.some(s => s.audioUrl || s.audioBase64)
        ? segments.filter(s => s.audioUrl || s.audioBase64)
        : segments;

    // Calculate pagination
    const totalPages = Math.max(1, Math.ceil(filteredSegments.length / itemsPerPage));
    const currentPage = Math.min(requestedPage, totalPages);
    const paginatedSegments = filteredSegments.slice(
        (currentPage - 1) * itemsPerPage, 
        currentPage * itemsPerPage
    );

    // Reset page if filter changes
    const handleToggleFilter = () => {
        // From the problems view, this button goes back to the normal list.
        if (showingIssues) setOnlyIssues(false);
        else setFilterGenerated(!filterGenerated);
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
            fd.append('follow_accent', String(followAccent));
            if (seg.direction) fd.append('direction', JSON.stringify(seg.direction));
            if (jobId !== null) {
                fd.append('job_id', String(jobId));
                fd.append('segment_index', String(seg.index));
                fd.append('original_filename', jobName);
            }

            const data = await ttsApi.generateSegment(fd);
            // The WAV is already on disk, so reopening that job picks it up.
            if (currentJobIdRef.current !== jobId) return;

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
            setPendingDirections(prev => {
                const next = new Set(prev);
                next.delete(seg.index);
                return next;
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

    // Outside the page panels: their blur would make "fixed" relative to them.
    return createPortal(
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
                        {issueCount > 0 && (
                            <button
                                onClick={() => { setOnlyIssues(!showingIssues); setCurrentPage(1); }}
                                aria-pressed={showingIssues}
                                className={`px-3 py-1.5 flex items-center gap-1 rounded-lg text-[10px] font-bold uppercase transition-all border ${
                                    showingIssues
                                    ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                                    : 'bg-slate-800 border-slate-700 text-amber-400'
                                }`}
                            >
                                <AlertTriangle size={12} /> Problems ({issueCount})
                            </button>
                        )}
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
                        
                        <div className="mr-4">
                            <SpeedControl
                                label="General speech speed"
                                value={speed}
                                onChange={changeSpeed}
                                allowFit={!segmentLabel}
                                disabled={isApplyingSpeed}
                            />
                        </div>

                        {/* Pagination Controls Top */}
                        {totalPages > 1 && (
                            <div className="flex items-center gap-2 bg-slate-800/50 p-2 rounded-xl border border-slate-700/50">
                                <button 
                                    disabled={currentPage === 1}
                                    onClick={() => setCurrentPage(currentPage - 1)}
                                    aria-label="Previous page"
                                    title="Previous page"
                                    className="p-1.5 hover:bg-slate-700 disabled:opacity-30 rounded-lg transition"
                                >
                                    <ChevronLeft size={16} />
                                </button>
                                <span className="text-[10px] font-bold font-mono px-2">
                                    {currentPage} / {totalPages}
                                </span>
                                <button 
                                    disabled={currentPage === totalPages}
                                    onClick={() => setCurrentPage(currentPage + 1)}
                                    aria-label="Next page"
                                    title="Next page"
                                    className="p-1.5 hover:bg-slate-700 disabled:opacity-30 rounded-lg transition"
                                >
                                    <ChevronRight size={16} />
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
                                        {segmentLabel
                                            ? segmentLabel(seg)
                                            : `${Math.floor(seg.start_ms / 1000)}s → ${Math.floor(seg.end_ms / 1000)}s`}
                                    </span>
                                    {audioIssues.missing.has(seg.index) && (
                                        <span className="flex items-center gap-1 text-[10px] font-bold text-rose-300 bg-rose-500/10 border border-rose-500/30 px-2 py-0.5 rounded-full">
                                            <AlertTriangle size={10} /> Missing audio
                                        </span>
                                    )}
                                    {audioIssues.silent.has(seg.index) && (
                                        <span className="flex items-center gap-1 text-[10px] font-bold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full">
                                            <VolumeX size={10} /> Silent audio
                                        </span>
                                    )}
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
                                            playbackRate={timings.get(seg.index)?.factor ?? 1}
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

                            {getActiveAudioUrl(seg) && (
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <SpeedControl
                                        label={`Speed of segment ${seg.index}`}
                                        value={seg.speed}
                                        onChange={value => handleSegmentSpeed(seg.index, value)}
                                        allowInherit
                                        allowFit={!segmentLabel}
                                        disabled={regeneratingIds[seg.index]}
                                    />
                                    <SegmentTimingLabel timing={timings.get(seg.index)} />
                                </div>
                            )}

                            <div className="flex flex-wrap items-center gap-3">
                                <DirectionControl
                                    target={`segment ${seg.index}`}
                                    value={seg.direction}
                                    onChange={direction => handleSegmentDirection(seg.index, direction)}
                                    emotions={modelOf(seg)?.emotions ?? []}
                                    styles={modelOf(seg)?.styles ?? []}
                                    disabled={regeneratingIds[seg.index]}
                                />
                                {pendingDirections.has(seg.index) && (
                                    <span role="status" className="text-[11px] text-amber-300">Regenerate to hear it</span>
                                )}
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
                                    setCurrentPage(currentPage - 1);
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
                                    setCurrentPage(currentPage + 1);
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
        </div>,
        document.body
    );
};
