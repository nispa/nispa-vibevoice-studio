import { useCallback, useRef, useState } from 'react';
import { useGlobalContext } from '../context/GlobalContext';
import { API_BASE_URL } from '../services/apiClient';
import { jobsApi } from '../services/jobsApi';
import { ttsApi } from '../services/ttsApi';
import { NATURAL_SPEED } from '../types/speed';
import type { SpeechSpeed } from '../types/speed';
import { showToast } from '../utils/uiEvents';

interface JobSpeedOptions {
    jobId: number | null;
    /** Without audio there is no final file to rebuild. */
    hasAudio: boolean;
    checkJobAudio: (jobId: number) => Promise<void>;
    onFinalAudioUrl?: (url: string) => void;
}

/**
 * General speech speed of the current job. On a saved job a change is stored at
 * once and the final voiceover is rebuilt; otherwise it is used by the next save.
 */
export function useJobSpeed({ jobId, hasAudio, checkJobAudio, onFinalAudioUrl }: JobSpeedOptions) {
    const { audioUrl, setAudioUrl } = useGlobalContext();
    const [speed, setSpeed] = useState<SpeechSpeed>(NATURAL_SPEED);
    const [isApplyingSpeed, setIsApplyingSpeed] = useState(false);
    const seqRef = useRef(0);
    // Saves are sent in order, so the last choice is the one that stays.
    const queueRef = useRef<Promise<void>>(Promise.resolve());

    /** Shows the speed of a job just loaded, without saving anything. */
    const loadSpeed = useCallback((value: SpeechSpeed | null | undefined) => {
        seqRef.current++;
        setIsApplyingSpeed(false);
        setSpeed(value ?? NATURAL_SPEED);
    }, []);

    const changeSpeed = useCallback((value: SpeechSpeed | null): Promise<void> => {
        const next = value ?? NATURAL_SPEED;
        setSpeed(next);
        if (jobId === null) return Promise.resolve();

        const seq = ++seqRef.current;
        setIsApplyingSpeed(true);
        queueRef.current = queueRef.current.then(async () => {
            try {
                const res = await jobsApi.put(jobId, { speed: next });
                if (!res.ok) throw new Error(`Save failed (${res.status})`);
                if (seq !== seqRef.current) return; // a newer choice follows
                await checkJobAudio(jobId);
                if (!hasAudio) return;
                const format = audioUrl?.split('?')[0].toLowerCase().endsWith('.wav') ? 'wav' : 'mp3';
                const { audio_url } = await ttsApi.rebuildFinalAudio(jobId, format);
                if (seq !== seqRef.current) return;
                const url = `${API_BASE_URL}${audio_url}?v=${Date.now()}`;
                setAudioUrl(url);
                onFinalAudioUrl?.(url);
            } catch (err) {
                if (seq !== seqRef.current) return;
                showToast(`Final voiceover not updated: ${err instanceof Error ? err.message : String(err)}`, 'error');
            } finally {
                if (seq === seqRef.current) setIsApplyingSpeed(false);
            }
        });
        return queueRef.current;
    }, [audioUrl, checkJobAudio, hasAudio, jobId, onFinalAudioUrl, setAudioUrl]);

    return { speed, loadSpeed, changeSpeed, isApplyingSpeed };
}
