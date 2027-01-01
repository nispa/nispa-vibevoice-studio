import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import ScriptMode from './index';
import { useGlobalContext } from '../../context/GlobalContext';
import { useJobArchive } from '../../hooks/useJobArchive';
import type { Job } from '../../hooks/useJobArchive';
import { jobsApi } from '../../services/jobsApi';
import { ttsApi } from '../../services/ttsApi';

vi.mock('../../context/GlobalContext');
vi.mock('../../hooks/useJobArchive');
vi.mock('../../services/jobsApi', () => ({ jobsApi: { relinkAudio: vi.fn(), put: vi.fn() } }));
vi.mock('../../services/ttsApi', () => ({ ttsApi: { generateSegment: vi.fn(), rebuildFinalAudio: vi.fn() } }));
vi.mock('../../components/ui/AudioWaveformPlayer', () => ({ AudioWaveformPlayer: () => null }));

const line = (index: number, speaker: string, voice: string, audioUrl?: string) => ({
    index, start_ms: 0, end_ms: 0, text: `Line ${index}`, original_text: speaker,
    voice_id: voice, model_name: 'omnivoice-0.2', language: 'English', voice_description: 'calm', audioUrl,
});
const job = {
    id: 93, original_filename: 'Script: "Hi..." (2 speakers)', status: 'completed', workflow_type: 'script',
    model_name: 'omnivoice-0.2', language: 'English', updated_at: '2027-01-01', created_at: '2027-01-01',
    audio_url: '/outputs/job_93_final.mp3', subtitle_segments: [],
    notes: JSON.stringify({ raw_script: 'Ann: Line 1\nBob: Line 2', speaker_voice_map: { Ann: 'uk-ann', Bob: 'uk-bob' } }),
    modified_segments: [line(1, 'Ann', 'uk-ann', 'data/audio-rendering/s_93/1.wav'), line(2, 'Bob', 'uk-bob')],
} as unknown as Job;

describe('Script Mode saved lines', () => {
    const setAudioUrl = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useGlobalContext).mockReturnValue({
            isProcessing: false, models: [], voices: [], audioUrl: null, setAudioUrl, setIsProcessing: vi.fn(),
        } as unknown as ReturnType<typeof useGlobalContext>);
        vi.mocked(useJobArchive).mockReturnValue({
            jobs: [job], loading: false, loadJobs: vi.fn(), deleteJob: vi.fn(),
        } as unknown as ReturnType<typeof useJobArchive>);
        vi.mocked(jobsApi.relinkAudio).mockResolvedValue({ job, relinked: [], missing: [2], silent: [] });
        vi.mocked(jobsApi.put).mockResolvedValue({ ok: true } as Response);
    });

    it('flags a missing line on load and regenerates it with its own voice settings', async () => {
        render(<ScriptMode />);
        fireEvent.click(screen.getByTitle('Open saved untimed script jobs'));
        fireEvent.click(screen.getByRole('button', { name: /Load into Editor/ }));

        expect(await screen.findByText('1 missing')).toBeInTheDocument();
        expect(setAudioUrl).toHaveBeenLastCalledWith(expect.stringMatching(/job_93_final\.mp3\?v=2027-01-01$/));

        fireEvent.click(screen.getByRole('button', { name: /Review Audio/ }));
        fireEvent.click(screen.getByRole('button', { name: /Problems \(1\)/ }));
        expect(screen.getAllByText('Bob').some(el => el.tagName === 'SPAN')).toBe(true);
        expect(screen.getByText('Missing audio')).toBeInTheDocument();

        vi.mocked(ttsApi.generateSegment).mockResolvedValue({ audio_base64: '', audio_path: 'data/audio-rendering/s_93/2.wav' });
        vi.mocked(ttsApi.rebuildFinalAudio).mockResolvedValue({ audio_url: '/outputs/job_93_final.mp3', format: 'mp3' });
        fireEvent.click(screen.getByTitle('Regenerate this segment'));
        await waitFor(() => expect(ttsApi.rebuildFinalAudio).toHaveBeenCalledWith(93, 'mp3'));
        // Scripts have no subtitle time to fit.
        expect(screen.queryByText('Fit subtitle time')).not.toBeInTheDocument();

        const sent = vi.mocked(ttsApi.generateSegment).mock.calls[0][0];
        expect(['voice_id', 'model_name', 'language', 'voice_description', 'original_filename'].map(k => sent.get(k)))
            .toEqual(['uk-bob', 'omnivoice-0.2', 'English', 'calm', job.original_filename]);
        const saved = vi.mocked(jobsApi.put).mock.calls[0][1] as { modified_segments: { audioUrl: string }[] };
        expect(saved.modified_segments.map(s => s.audioUrl)).toEqual([
            'data/audio-rendering/s_93/1.wav', 'data/audio-rendering/s_93/2.wav',
        ]);
    });
});
