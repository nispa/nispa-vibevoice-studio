import { apiFetch, apiPostForm, API_BASE_URL } from './apiClient';

export interface TranscribeResponse {
    text: string;
    /** Language it was recognized in. */
    language: string;
    /** False when that is not the language in the voice ID. */
    matches_voice: boolean;
}

export const voicesApi = {
    delete: (voiceId: string) =>
        apiFetch(`/api/voices/${voiceId}`, { method: 'DELETE' }),

    saveTranscription: (voiceId: string, transcription: string) =>
        apiFetch(`/api/voices/${voiceId}/transcription`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ transcription })
        }),

    /** Transcribes a voice locally; the text is not saved. */
    transcribe: (voiceId: string) =>
        apiPostForm<TranscribeResponse>(`/api/voices/${encodeURIComponent(voiceId)}/transcribe`, new FormData()),

    upload: (body: FormData) =>
        apiFetch('/api/upload-voice', { method: 'POST', body }),

    reprocess: (voiceId: string) =>
        apiFetch(`/api/voices/${voiceId}/reprocess`, { method: 'POST' }),

    audioUrl: (voiceId: string) =>
        `${API_BASE_URL}/api/voices/${voiceId}/audio?t=${Date.now()}`,
};
