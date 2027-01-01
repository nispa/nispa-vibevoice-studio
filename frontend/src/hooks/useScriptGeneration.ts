import { useState, useRef } from 'react';
import { useScriptContext } from '../features/script/context/ScriptContext';
import { useGlobalContext } from '../context/GlobalContext';
import { ttsApi } from '../services/ttsApi';
import { apiFetch, API_BASE_URL } from '../services/apiClient';
import type { SseMessage, SseNewSegment } from '../types/sse';
import type { GeneratedSegment } from '../types/generated';
import { base64ToBlobUrl } from '../utils/audio';

/**
 * Custom hook to manage the script-based audio generation workflow.
 * 
 * Handles state for the progress modal, SSE stream consumption for real-time updates,
 * and communication with the backend for generation and cancellation.
 * 
 * @returns {object} An object containing state and handlers for script generation.
 */
export const useScriptGeneration = () => {
    const { 
        scriptFile, scriptText, speakers, 
        selectedModel, selectedLanguage, 
        voiceDescription, setErrorMsg, openJobAudio, speed, followAccent
    } = useScriptContext();
    const { setIsProcessing, setAudioUrl, models, voices } = useGlobalContext();

    const [showProgressModal, setShowProgressModal] = useState(false);
    const [progressMessages, setProgressMessages] = useState<string[]>([]);
    const [progressValue, setProgressValue] = useState(0);
    const [generatedSegments, setGeneratedSegments] = useState<GeneratedSegment[]>([]);
    const [currentTaskId, setCurrentTaskId] = useState<string | null>(null);
    const abortControllerRef = useRef<AbortController | null>(null);

    /**
     * Internal handler to process individual messages from the SSE stream.
     * 
     * @param {any} message - The parsed message from the SSE stream.
     */
    const handleProgressMessage = (message: SseMessage) => {
        const timestamp = new Date().toLocaleTimeString();

        if (message.type === 'progress') {
            if (message.current_item && message.total_items) {
                const calcProgress = (message.current_item / message.total_items) * 100;
                setProgressValue(calcProgress);
            } else if (message.progress !== undefined) {
                setProgressValue(message.progress);
            }
            
            if (message.status) {
                const cleanStatus = message.status.replace(/^\[\d{1,2}:\d{2}:\d{2}\]\s*/, '');
                setProgressMessages(prev => [...prev, `[${timestamp}] ${cleanStatus}`]);
            }
        }

        if (message.type === 'progress' || message.type === 'complete') {
            if (message.new_segments && message.new_segments.length > 0) {
                const newPreviewSegments: GeneratedSegment[] = message.new_segments.map((seg: SseNewSegment) => ({
                    index: seg.index,
                    text: seg.text,
                    audioUrl: base64ToBlobUrl(seg.audio_b64),
                    audioBase64: seg.audio_b64,
                    voice_id: seg.voice_id,
                    model_name: seg.model_name,
                    language: seg.language
                }));
                setGeneratedSegments(prev => [...prev, ...newPreviewSegments]);
            }
        }

        if (message.type === 'complete' && message.audioUrl) {
            setProgressValue(100);
            setProgressMessages(prev => [...prev, `[${timestamp}] ✓ Complete!`]);

            const url = `${API_BASE_URL}${message.audioUrl}`;
            setAudioUrl(url);

            setTimeout(() => {
                setShowProgressModal(false);
            }, 1000);
        } else if (message.type === 'error') {
            const cleanErr = (message.message || 'An unexpected error occurred').replace(/^\[\d{1,2}:\d{2}:\d{2}\]\s*/, '');
            setProgressMessages(prev => [...prev, `[${timestamp}] ✗ Error: ${cleanErr}`]);
            setErrorMsg(cleanErr);
        }
    };

    /**
     * Initiates the script generation process by sending a request to the backend.
     * Validates script content and speaker mappings before starting.
     */
    const handleGenerate = async () => {
        const scriptContent = scriptFile || scriptText.trim();

        if (!scriptContent) {
            setErrorMsg("Please upload a script file or paste script text.");
            return;
        }

        if (speakers.length === 0) {
            setErrorMsg("No speakers detected in the script.");
            return;
        }

        const missingSpeakers = speakers.filter(s => !s.voiceId);
        if (missingSpeakers.length > 0) {
            setErrorMsg(`Please assign voices to all speakers: ${missingSpeakers.map(s => s.name).join(', ')}`);
            return;
        }

        const selectedModelData = models.find(m => m.id === selectedModel);
        if (selectedModelData?.installed === false) {
            setErrorMsg(`Model "${selectedModelData.name}" is not installed yet. Please run "python backend/scripts/download_model.py" or use install.bat to install it.`);
            return;
        }
        if (selectedModelData?.requires_transcript) {
            const invalidVoices: string[] = [];
            speakers.forEach(s => {
                const v = voices.find(voice => voice.id === s.voiceId);
                if (!v?.transcription?.trim()) {
                    invalidVoices.push(s.name);
                }
            });
            if (invalidVoices.length > 0) {
                setErrorMsg(`The selected model (${selectedModelData.name}) requires verified transcripts for: ${invalidVoices.join(', ')}. Please add transcripts in Voice Management.`);
                return;
            }
        }

        setErrorMsg('');
        setIsProcessing(true);
        setAudioUrl(null);
        setShowProgressModal(true);
        setProgressMessages([]);
        setProgressValue(0);
        setGeneratedSegments([]);

        const speakerVoiceMap: Record<string, string> = {};
        speakers.forEach(speaker => {
            speakerVoiceMap[speaker.name] = speaker.voiceId;
        });

        const formData = new FormData();
        if (scriptFile) {
            formData.append('script_file', scriptFile);
        } else {
            formData.append('script_text', scriptText);
        }
        formData.append('model_name', selectedModel);
        formData.append('speaker_voice_map', JSON.stringify(speakerVoiceMap));
        formData.append('language', selectedLanguage);
        formData.append('follow_accent', String(followAccent ?? true));
        if (speed) formData.append('speed', JSON.stringify(speed));

        // Voice Design support
        if (selectedModelData?.supports_voice_design && voiceDescription) {
            formData.append('voice_description', voiceDescription);
        }

        try {
            const { task_id: taskId, job_id: jobId } = await ttsApi.submitScriptTask(formData);
            setCurrentTaskId(taskId);

            abortControllerRef.current = new AbortController();
            const streamResponse = await apiFetch(`/api/tasks/${taskId}/stream`, {
                signal: abortControllerRef.current.signal,
            });

            if (!streamResponse.ok) {
                throw new Error(`Stream Error: ${streamResponse.status}`);
            }

            const reader = streamResponse.body?.getReader();
            if (!reader) {
                throw new Error('Could not read response body');
            }

            const decoder = new TextDecoder();
            let buffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        try {
                            const message = JSON.parse(line.slice(6));
                            handleProgressMessage(message);
                        } catch (e) {
                            console.error('Failed to parse SSE message:', e);
                        }
                    }
                }
            }

            if (buffer.startsWith('data: ')) {
                try {
                    const message = JSON.parse(buffer.slice(6));
                    handleProgressMessage(message);
                } catch (e) {
                    console.error('Failed to parse final SSE message:', e);
                }
            }

            // Load the saved lines and report the ones that failed.
            if (jobId) void openJobAudio(jobId);
        } catch (err: unknown) {
            if (err instanceof Error && err.name === 'AbortError') {
                console.log('Generation stream disconnected.');
                return;
            }
            setErrorMsg(err instanceof Error ? err.message : 'An unexpected error occurred.');
            setShowProgressModal(false);
        } finally {
            setIsProcessing(false);
            abortControllerRef.current = null;
            setCurrentTaskId(null);
        }
    };

    /**
     * Aborts the current generation process both locally and on the backend.
     */
    const handleCancelGeneration = async () => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
            abortControllerRef.current = null;
        }

        if (currentTaskId) {
            try {
                await ttsApi.cancelTask(currentTaskId, false);
            } catch (e) {
                console.error("Failed to cancel task on backend:", e);
            }
            setCurrentTaskId(null);
        }

        setIsProcessing(false);
        const timestamp = new Date().toLocaleTimeString();
        setProgressMessages(prev => [...prev, `[${timestamp}] ✗ Generation canceled by user.`]);
    };

    return {
        showProgressModal,
        setShowProgressModal,
        progressMessages,
        setProgressMessages,
        progressValue,
        setProgressValue,
        generatedSegments,
        setGeneratedSegments,
        handleGenerate,
        handleCancelGeneration
    };
};
