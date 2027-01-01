import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Job } from '../../../hooks/useJobArchive';
import { useGlobalContext } from '../../../context/GlobalContext';
import { API_BASE_URL } from '../../../services/apiClient';
import { jobsApi } from '../../../services/jobsApi';
import { useJobAudioCheck, segmentsFromJob, notifyAudioCheck } from '../../../hooks/useJobAudioCheck';
import { useJobSpeed } from '../../../hooks/useJobSpeed';
import type { SegmentTiming, SpeechSpeed } from '../../../types/speed';
import type { AudioIssues } from '../../../hooks/useJobAudioCheck';
import type { SubtitleSegment } from '../../subtitle/context/SubtitleContext';
import { showToast } from '../../../utils/uiEvents';

/**
 * Represents a speaker identified in a script and their assigned voice.
 */
export interface Speaker {
    id: string;
    name: string;
    voiceId: string;
}

const DRAFT_STORAGE_KEY = 'nispa_script_draft_v1';

interface ScriptDraft {
    scriptText: string;
    speakers: Speaker[];
    selectedModel: string;
    selectedLanguage: string;
    voiceDescription: string;
}

function loadDraft(): Partial<ScriptDraft> {
    try {
        const item = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (item) {
            return JSON.parse(item);
        }
    } catch (e) {
        console.warn('Failed to load script draft from localStorage', e);
    }
    return {};
}

/**
 * Properties provided by the ScriptContext.
 */
interface ScriptContextProps {
    scriptFile: File | null;
    setScriptFile: (file: File | null) => void;
    scriptText: string;
    setScriptText: (text: string) => void;
    speakers: Speaker[];
    setSpeakers: (speakers: Speaker[] | ((prev: Speaker[]) => Speaker[])) => void;
    detectedSpeakers: string[];
    setDetectedSpeakers: (speakers: string[]) => void;
    selectedModel: string;
    setSelectedModel: (model: string) => void;
    selectedLanguage: string;
    setSelectedLanguage: (lang: string) => void;
    voiceDescription: string;
    setVoiceDescription: (desc: string) => void;
    errorMsg: string;
    setErrorMsg: (msg: string) => void;
    clearDraft: () => void;
    loadFromScriptJob: (job: Job) => void;
    hasDraft: boolean;

    /** Generated job whose lines can be checked, reviewed and regenerated. */
    loadedJob: { id: number; name: string } | null;
    jobSegments: SubtitleSegment[];
    setJobSegments: React.Dispatch<React.SetStateAction<SubtitleSegment[]>>;
    /** Opens the saved lines of a job, recovering and checking their audio. */
    openJobAudio: (jobId: number) => Promise<void>;
    audioIssues: AudioIssues;
    isCheckingAudio: boolean;
    timings: ReadonlyMap<number, SegmentTiming>;
    /** General speech speed, for the open job and for the next generation. */
    speed: SpeechSpeed;
    changeSpeed: (speed: SpeechSpeed | null) => Promise<void>;
    isApplyingSpeed: boolean;
    /** Use the voice transcript, where the model allows a choice. */
    followAccent: boolean;
    changeFollowAccent: (followAccent: boolean) => void;
    checkJobAudio: (jobId: number, notify?: boolean) => Promise<void>;
}

const ScriptContext = createContext<ScriptContextProps | undefined>(undefined);

/**
 * Context Provider for managing the state of script-based audio generation.
 * 
 * Auto-persists drafts to localStorage and allows restoring past script jobs.
 */
export const ScriptProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const initialDraft = useMemo(() => loadDraft(), []);

    let setAudioUrl: ((url: string | null) => void) | undefined;
    try {
        const globalCtx = useGlobalContext();
        setAudioUrl = globalCtx?.setAudioUrl;
    } catch {
        // Fallback for isolated unit tests
    }

    const [scriptFile, setScriptFile] = useState<File | null>(null);
    const [scriptText, setScriptText] = useState<string>(initialDraft.scriptText || '');
    const [speakers, setSpeakers] = useState<Speaker[]>(
        initialDraft.speakers && initialDraft.speakers.length > 0
            ? initialDraft.speakers
            : [{ id: '1', name: 'Speaker1', voiceId: '' }]
    );
    const [detectedSpeakers, setDetectedSpeakers] = useState<string[]>([]);
    const [selectedModel, setSelectedModel] = useState<string>(
        initialDraft.selectedModel || 'qwen3-1.7b-base'
    );
    const [selectedLanguage, setSelectedLanguage] = useState<string>(
        initialDraft.selectedLanguage || 'English'
    );
    const [voiceDescription, setVoiceDescription] = useState<string>(
        initialDraft.voiceDescription || ''
    );
    const [errorMsg, setErrorMsg] = useState('');

    const [loadedJob, setLoadedJob] = useState<{ id: number; name: string } | null>(null);
    const [jobSegments, setJobSegments] = useState<SubtitleSegment[]>([]);
    const openSeqRef = useRef(0);
    const { audioIssues, timings, isCheckingAudio, checkJobAudio, setCheckResult } =
        useJobAudioCheck(loadedJob?.id ?? null, jobSegments, setJobSegments, true);
    const { speed, loadSpeed, changeSpeed, isApplyingSpeed } = useJobSpeed({
        jobId: loadedJob?.id ?? null,
        hasAudio: jobSegments.some(s => s.audioUrl),
        checkJobAudio,
    });

    const [followAccent, setFollowAccent] = useState(true);
    const loadedJobId = loadedJob?.id;
    const changeFollowAccent = useCallback((value: boolean) => {
        setFollowAccent(value);
        if (loadedJobId === undefined) return;
        jobsApi.put(loadedJobId, { follow_accent: value })
            .catch(err => console.error('Failed to save follow accent:', err));
    }, [loadedJobId]);

    const closeJobAudio = useCallback(() => {
        openSeqRef.current++;
        setLoadedJob(null);
        setJobSegments([]);
        setCheckResult(null);
    }, [setCheckResult]);

    const openJobAudio = useCallback(async (jobId: number) => {
        closeJobAudio();
        const seq = openSeqRef.current;
        try {
            const result = await jobsApi.relinkAudio(jobId);
            if (seq !== openSeqRef.current) return; // another job was opened meanwhile
            setLoadedJob({ id: result.job.id, name: result.job.original_filename });
            setJobSegments(segmentsFromJob(result.job));
            loadSpeed(result.job.speed);
            setFollowAccent(result.job.follow_accent ?? true);
            setCheckResult(result);
            notifyAudioCheck(result);
        } catch (err) {
            console.error('Failed to open script job audio:', err);
            if (seq === openSeqRef.current) showToast('Could not check the audio of this script job.', 'error');
        }
    }, [closeJobAudio, loadSpeed, setCheckResult]);

    /**
     * Synchronizes detected speakers into the speakers list whenever 
     * the parser identifies new names in the script content, preserving existing voice assignments.
     */
    const handleSetDetectedSpeakers = useCallback((newDetected: string[]) => {
        setDetectedSpeakers(newDetected);
        if (newDetected.length > 0) {
            setSpeakers(prev => {
                const existingMap = new Map(prev.map(s => [s.name, s.voiceId]));
                return newDetected.map(name => ({
                    id: `${name}-${Date.now()}-${Math.random()}`,
                    name,
                    voiceId: existingMap.get(name) || ''
                }));
            });
        }
    }, []);

    /**
     * Auto-save draft to localStorage whenever relevant state changes.
     */
    useEffect(() => {
        try {
            if (scriptText.trim().length > 0 || speakers.some(s => s.voiceId)) {
                const draft: ScriptDraft = {
                    scriptText,
                    speakers,
                    selectedModel,
                    selectedLanguage,
                    voiceDescription
                };
                localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
            }
        } catch (e) {
            console.warn('Failed to save script draft to localStorage', e);
        }
    }, [scriptText, speakers, selectedModel, selectedLanguage, voiceDescription]);

    const clearDraft = useCallback(() => {
        setScriptText('');
        setScriptFile(null);
        setSpeakers([{ id: '1', name: 'Speaker1', voiceId: '' }]);
        setDetectedSpeakers([]);
        setVoiceDescription('');
        closeJobAudio();
        setAudioUrl?.(null);
        try {
            localStorage.removeItem(DRAFT_STORAGE_KEY);
        } catch (e) {
            console.warn('Failed to clear script draft from localStorage', e);
        }
    }, [closeJobAudio, setAudioUrl]);

    const loadFromScriptJob = useCallback((job: Job) => {
        let rawText = '';
        let speakerMap: Record<string, string> = {};
        let description = job.modified_segments?.find(s => s.voice_description)?.voice_description || '';

        if (job.notes) {
            try {
                const parsed = JSON.parse(job.notes);
                rawText = parsed.raw_script || '';
                speakerMap = parsed.speaker_voice_map || {};
                description = parsed.voice_description || description;
            } catch {
                // Ignore parse errors
            }
        }

        if (!rawText && job.modified_segments && job.modified_segments.length > 0) {
            rawText = job.modified_segments
                .map(s => `${s.original_text || 'Speaker'}: ${s.text}`)
                .join('\n\n');
        }

        if (rawText) {
            setScriptText(rawText);
        }
        if (job.model_name) {
            setSelectedModel(job.model_name);
        }
        if (job.language) {
            setSelectedLanguage(job.language);
        }
        setVoiceDescription(description);

        if (Object.keys(speakerMap).length > 0) {
            const restoredSpeakers: Speaker[] = Object.entries(speakerMap).map(([name, voiceId]) => ({
                id: `${name}-${Date.now()}-${Math.random()}`,
                name,
                voiceId
            }));
            setSpeakers(restoredSpeakers);
        }

        if (job.audio_url) {
            const fullUrl = job.audio_url.startsWith('http')
                ? job.audio_url
                : `${API_BASE_URL}${job.audio_url}`;
            // A rebuilt final file keeps its name: the version avoids a cached copy.
            setAudioUrl?.(`${fullUrl}?v=${encodeURIComponent(job.updated_at)}`);
        } else {
            setAudioUrl?.(null);
        }

        void openJobAudio(job.id);
    }, [openJobAudio, setAudioUrl]);

    const hasDraft = scriptText.trim().length > 0;

    const contextValue = useMemo(() => ({
        scriptFile, setScriptFile,
        scriptText, setScriptText,
        speakers, setSpeakers,
        detectedSpeakers, setDetectedSpeakers: handleSetDetectedSpeakers,
        selectedModel, setSelectedModel,
        selectedLanguage, setSelectedLanguage,
        voiceDescription, setVoiceDescription,
        errorMsg, setErrorMsg,
        clearDraft,
        loadFromScriptJob,
        hasDraft,
        loadedJob, jobSegments, setJobSegments, openJobAudio,
        audioIssues, timings, isCheckingAudio, checkJobAudio,
        speed, changeSpeed, isApplyingSpeed,
        followAccent, changeFollowAccent
    }), [
        scriptFile,
        scriptText,
        speakers,
        detectedSpeakers,
        handleSetDetectedSpeakers,
        selectedModel,
        selectedLanguage,
        voiceDescription,
        errorMsg,
        clearDraft,
        loadFromScriptJob,
        hasDraft,
        loadedJob,
        jobSegments,
        openJobAudio,
        audioIssues,
        timings,
        isCheckingAudio,
        checkJobAudio,
        speed,
        changeSpeed,
        isApplyingSpeed,
        followAccent,
        changeFollowAccent
    ]);

    return (
        <ScriptContext.Provider value={contextValue}>
            {children}
        </ScriptContext.Provider>
    );
};

export const useScriptContext = () => {
    const context = useContext(ScriptContext);
    if (context === undefined) {
        throw new Error('useScriptContext must be used within a ScriptProvider');
    }
    return context;
};
