/** Speech speed of a job or of one segment; a segment without one follows the job. */
export interface SpeechSpeed {
    /** 'fit' speeds up only the audio that exceeds its subtitle. */
    mode: 'natural' | 'wpm' | 'fit';
    wpm?: number | null;
}

export const NATURAL_SPEED: SpeechSpeed = { mode: 'natural' };
export const MIN_WPM = 60;
export const MAX_WPM = 300;
export const DEFAULT_WPM = 150;

/** Timing measured by the backend, before and after the speed setting. */
export interface SegmentTiming {
    index: number;
    natural_wpm: number | null;
    wpm: number | null;
    /** Tempo factor; above 1 is faster. */
    factor: number;
    duration_ms: number;
    /** The target needs more than the allowed factor, so it is only approached. */
    limited: boolean;
}
