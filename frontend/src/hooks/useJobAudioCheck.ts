import { useCallback, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { SubtitleSegment } from '../features/subtitle/context/SubtitleContext';
import type { Job, Segment } from './useJobArchive';
import { jobsApi } from '../services/jobsApi';
import type { RelinkAudioResponse } from '../services/jobsApi';
import { API_BASE_URL } from '../services/apiClient';
import { filePathToHttpUrl } from '../utils/audio';
import type { SegmentTiming } from '../types/speed';
import { showToast } from '../utils/uiEvents';

/** Segments whose audio needs attention, by segment index. */
export interface AudioIssues {
    missing: ReadonlySet<number>;
    silent: ReadonlySet<number>;
}

interface AudioCheck {
    jobId: number;
    missing: number[];
    silent: number[];
    timings: ReadonlyMap<number, SegmentTiming>;
}

const NO_TIMINGS: ReadonlyMap<number, SegmentTiming> = new Map();

const toCheck = (jobId: number, { missing, silent, timings = [] }: RelinkAudioResponse): AudioCheck => ({
    jobId, missing, silent, timings: new Map(timings.map(t => [t.index, t])),
});

const hasAudio = (s: SubtitleSegment) => Boolean(s.audioUrl || s.audioBase64);

/** Converts the stored segments of a job for the UI, with playable audio URLs. */
export function segmentsFromJob(job: Job): SubtitleSegment[] {
    return (job.modified_segments || job.subtitle_segments || []).map((s: Segment) => ({
        ...s,
        audioUrl: s.audioUrl ? filePathToHttpUrl(s.audioUrl, API_BASE_URL) : undefined,
        isApproved: !!s.isApproved,
    }));
}

/** Reports the outcome of an audio check to the user. */
export function notifyAudioCheck({ job, relinked, missing, silent }: RelinkAudioResponse) {
    const parts = [
        relinked.length > 0 && `${relinked.length} recovered`,
        missing.length > 0 && `${missing.length} missing`,
        silent.length > 0 && `${silent.length} silent`,
    ].filter(Boolean);
    showToast(
        parts.length > 0
            ? `Audio check: ${parts.join(', ')}.`
            : `Audio check: all ${job.modified_segments.length} segments are fine.`,
        missing.length === 0 && silent.length === 0 ? 'success' : 'error'
    );
}

/**
 * Checks the audio of a saved job (missing, unreadable or silent segments) and
 * reconnects the files still on disk. Shared by Subtitle Mode and Script Mode.
 *
 * @param generated - True when the job was already generated, so segments without
 *   audio are a problem even if none has any.
 */
export function useJobAudioCheck(
    jobId: number | null,
    segments: SubtitleSegment[],
    setSegments: Dispatch<SetStateAction<SubtitleSegment[]>>,
    generated = false
) {
    // Valid only for the job it was run on
    const [audioCheck, setAudioCheck] = useState<AudioCheck | null>(null);
    const [isCheckingAudio, setIsCheckingAudio] = useState(false);
    const checkSeqRef = useRef(0);

    const audioIssues = useMemo<AudioIssues>(() => {
        // A draft that was never generated has nothing "missing" yet.
        if (!generated && !segments.some(hasAudio)) return { missing: new Set(), silent: new Set() };
        const check = audioCheck && audioCheck.jobId === jobId ? audioCheck : null;
        const unreadable = new Set(check?.missing);
        const quiet = new Set(check?.silent);
        return {
            missing: new Set(segments.filter(s => !hasAudio(s) || unreadable.has(s.index)).map(s => s.index)),
            silent: new Set(segments.filter(s => hasAudio(s) && quiet.has(s.index)).map(s => s.index)),
        };
    }, [audioCheck, generated, jobId, segments]);

    /** Uses a result obtained while loading a job, dropping any older check still running. */
    const setCheckResult = useCallback((result: RelinkAudioResponse | null) => {
        checkSeqRef.current++;
        setIsCheckingAudio(false);
        setAudioCheck(result && toCheck(result.job.id, result));
    }, []);

    const checkJobAudio = useCallback(async (id: number, notify = false) => {
        const seq = ++checkSeqRef.current;
        setIsCheckingAudio(true);
        try {
            const result = await jobsApi.relinkAudio(id);
            if (seq !== checkSeqRef.current) return;
            setAudioCheck(toCheck(id, result));

            // Fill only the gaps, so edits not saved yet are kept. A different text
            // means the segments were regrouped and the indexes no longer match.
            const saved = new Map(segmentsFromJob(result.job).map(s => [s.index, s]));
            const recovered = new Set(result.relinked);
            setSegments(prev => prev.map(s => {
                const match = saved.get(s.index);
                if (!match?.audioUrl || match.text !== s.text) return s;
                if (hasAudio(s) && !recovered.has(s.index)) return s;
                return { ...s, audioUrl: match.audioUrl, audioBase64: undefined };
            }));
            if (notify) notifyAudioCheck(result);
        } catch (err) {
            console.error('Audio check failed:', err);
            if (notify && seq === checkSeqRef.current) showToast('Audio check failed. Is the backend running?', 'error');
        } finally {
            if (seq === checkSeqRef.current) setIsCheckingAudio(false);
        }
    }, [setSegments]);

    const timings = audioCheck && audioCheck.jobId === jobId ? audioCheck.timings : NO_TIMINGS;

    return { audioIssues, timings, isCheckingAudio, checkJobAudio, setCheckResult };
}
