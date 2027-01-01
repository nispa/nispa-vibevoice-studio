import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JobReviewModal } from './JobReviewModal';
import { useSubtitleContext } from '../context/SubtitleContext';
import type { SubtitleSegment } from '../context/SubtitleContext';
import { useGlobalContext } from '../../../context/GlobalContext';
import { ttsApi } from '../../../services/ttsApi';

vi.mock('../context/SubtitleContext');
vi.mock('../../../context/GlobalContext');
vi.mock('../../../services/ttsApi', () => ({
    ttsApi: { generateSegment: vi.fn(), rebuildFinalAudio: vi.fn(), finalizeJob: vi.fn() },
}));
vi.mock('../../../services/apiClient', () => ({ API_BASE_URL: 'http://api' }));
vi.mock('../../../components/ui/AudioWaveformPlayer', () => ({ AudioWaveformPlayer: () => null }));
vi.mock('../../../components/ui/AudioTrimmer', () => ({ AudioTrimmer: () => null }));

const segments: SubtitleSegment[] = [
    { index: 1, start_ms: 0, end_ms: 1000, text: 'Hello there', audioUrl: 'http://api/audio-files/job_5/1.wav' },
] as SubtitleSegment[];

describe('JobReviewModal regeneration', () => {
    const setAudioUrl = vi.fn();
    const changeSpeed = vi.fn();
    const checkJobAudio = vi.fn().mockResolvedValue(undefined);
    const setCurrentAudioUrl = vi.fn();
    const updateJob = vi.fn().mockResolvedValue(undefined);

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useSubtitleContext).mockReturnValue({
            setSubtitleSegments: vi.fn(),
            updateJob,
            selectedVoiceId: 'en-uk',
            selectedModel: 'qwen3-1.7b-base',
            selectedLanguage: 'en',
            setCurrentAudioUrl,
            voiceDescription: '',
            followAccent: false,
            audioIssues: { missing: new Set(), silent: new Set() },
            checkJobAudio,
            timings: new Map([[1, { index: 1, natural_wpm: 120, wpm: 150, factor: 1.25, duration_ms: 4000, limited: false }]]),
            speed: { mode: 'natural' },
            changeSpeed,
            isApplyingSpeed: false,
        } as unknown as ReturnType<typeof useSubtitleContext>);
        vi.mocked(useGlobalContext).mockReturnValue({
            audioUrl: 'http://api/outputs/subtitle_voiceover_20261111.wav',
            setAudioUrl,
            models: [{ id: 'higgs', emotions: ['anger', 'awe'], styles: ['whispering'] }],
        } as unknown as ReturnType<typeof useGlobalContext>);
        vi.mocked(ttsApi.generateSegment).mockResolvedValue({
            audio_base64: 'AAAA',
            audio_path: 'data/audio-rendering/job_5/1.wav',
        });
        vi.mocked(ttsApi.rebuildFinalAudio).mockResolvedValue({ audio_url: '/outputs/job_5_final.wav', format: 'wav' });
    });

    it('rebuilds the final voiceover after a segment is regenerated and updates the result player', async () => {
        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={segments} />);

        fireEvent.click(screen.getByTitle('Regenerate this segment'));

        await waitFor(() => expect(setAudioUrl).toHaveBeenCalled());

        // DB is updated before the rebuild, with a plain file path (no cache-busting query)
        const saved = updateJob.mock.calls[0][1].modified_segments[0];
        expect(saved.audioUrl).toBe('data/audio-rendering/job_5/1.wav');
        expect(updateJob.mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(ttsApi.rebuildFinalAudio).mock.invocationCallOrder[0]
        );

        // Keeps the original output format and busts the player cache
        expect(ttsApi.rebuildFinalAudio).toHaveBeenCalledWith(5, 'wav');
        const url = setAudioUrl.mock.calls[0][0] as string;
        expect(url).toMatch(/^http:\/\/api\/outputs\/job_5_final\.wav\?v=\d+$/);
        expect(setCurrentAudioUrl).toHaveBeenCalledWith(url);
    });

    it('keeps the audio of the other segments when they only have a blob URL', async () => {
        const mixed = [
            segments[0],
            { index: 2, start_ms: 1000, end_ms: 2000, text: 'Untouched', audioUrl: 'blob:http://api/x', audioBase64: 'QkJC' },
            { index: 3, start_ms: 2000, end_ms: 3000, text: 'On disk', audioUrl: 'http://api/audio-files/job_5/3.wav?v=1' },
        ] as SubtitleSegment[];
        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={mixed} />);

        fireEvent.click(screen.getAllByTitle('Regenerate this segment')[0]);
        await waitFor(() => expect(updateJob).toHaveBeenCalled());

        const saved = updateJob.mock.calls[0][1].modified_segments as SubtitleSegment[];
        expect(saved.map(s => s.audioUrl)).toEqual([
            'data/audio-rendering/job_5/1.wav',
            'data:audio/wav;base64,QkJC',
            'data/audio-rendering/job_5/3.wav',
        ]);
    });

    it('marks missing and silent segments and can list only those', async () => {
        vi.mocked(useSubtitleContext).mockReturnValue({
            ...vi.mocked(useSubtitleContext)(),
            audioIssues: { missing: new Set([2]), silent: new Set([3]) },
        } as unknown as ReturnType<typeof useSubtitleContext>);
        const segs = [1, 2, 3].map(i => ({
            ...segments[0], index: i, text: `line ${i}`, audioUrl: i === 2 ? undefined : segments[0].audioUrl,
        }));
        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={segs} />);
        expect(screen.getByText('Silent audio')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Problems \(2\)/ }));
        expect(screen.queryByText(/line 1/)).not.toBeInTheDocument();
        expect(screen.getByText('Missing audio')).toBeInTheDocument();

        // A regenerated segment is checked again once saved.
        fireEvent.click(screen.getAllByTitle('Regenerate this segment')[1]);
        await waitFor(() => expect(checkJobAudio).toHaveBeenCalledWith(5));
    });

    it('saves the speed of one segment and passes the general one to the job', async () => {
        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={segments} />);
        expect(screen.getByText(/120 → 150 wpm \(×1\.25\)/)).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('General speech speed'), { target: { value: 'fit' } });
        expect(changeSpeed).toHaveBeenCalledWith({ mode: 'fit' });
        expect(updateJob).not.toHaveBeenCalled();

        fireEvent.change(screen.getByLabelText('Speed of segment 1'), { target: { value: 'wpm' } });
        await waitFor(() => expect(ttsApi.rebuildFinalAudio).toHaveBeenCalled());
        expect(updateJob.mock.calls[0][1].modified_segments[0].speed).toEqual({ mode: 'wpm', wpm: 150 });
        expect(ttsApi.generateSegment).not.toHaveBeenCalled();
    });

    it('saves an emotion without rebuilding and sends it when the segment is regenerated', async () => {
        const higgs = [{ ...segments[0], model_name: 'higgs' }];
        const Harness = () => {
            const [segs, setSegs] = useState<SubtitleSegment[]>(higgs);
            vi.mocked(useSubtitleContext).mockReturnValue({
                ...vi.mocked(useSubtitleContext)(), setSubtitleSegments: setSegs,
            } as unknown as ReturnType<typeof useSubtitleContext>);
            return <JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={segs} />;
        };
        render(<Harness />);

        fireEvent.change(screen.getByLabelText('Emotion of segment 1'), { target: { value: 'anger' } });
        expect(await screen.findByText('Regenerate to hear it')).toBeInTheDocument();
        await waitFor(() => expect(updateJob).toHaveBeenCalledTimes(1));
        expect(updateJob.mock.calls[0][1].modified_segments[0].direction).toEqual({ emotion: 'anger', style: null });
        expect(ttsApi.rebuildFinalAudio).not.toHaveBeenCalled();

        fireEvent.click(screen.getByTitle('Regenerate this segment'));
        await waitFor(() => expect(screen.queryByText('Regenerate to hear it')).not.toBeInTheDocument());
        const fd = vi.mocked(ttsApi.generateSegment).mock.calls[0][0];
        expect(JSON.parse(fd.get('direction') as string)).toEqual({ emotion: 'anger', style: null });
        expect(fd.get('follow_accent')).toBe('false');
    });

    it('reports a rebuild failure without losing the regenerated segment', async () => {
        vi.mocked(ttsApi.rebuildFinalAudio).mockRejectedValue(new Error('disk full'));
        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={segments} />);

        fireEvent.click(screen.getByTitle('Regenerate this segment'));

        expect(await screen.findByText(/final voiceover was not updated: disk full/)).toBeInTheDocument();
        expect(updateJob).toHaveBeenCalled();
        expect(setAudioUrl).not.toHaveBeenCalled();
    });

    it('sends the Voice Design description stored on the segment', async () => {
        const designSegs = [{ ...segments[0], model_name: 'qwen3-1.7b-voicedesign', voice_description: 'calm UK male' }];
        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={designSegs} />);

        fireEvent.click(screen.getByTitle('Regenerate this segment'));
        await waitFor(() => expect(updateJob).toHaveBeenCalled());

        const fd = vi.mocked(ttsApi.generateSegment).mock.calls[0][0];
        expect(fd.get('voice_description')).toBe('calm UK male');
        expect(fd.get('model_name')).toBe('qwen3-1.7b-voicedesign');
        expect(updateJob.mock.calls[0][1].modified_segments[0].voice_description).toBe('calm UK male');
    });

    it('falls back to the current Voice Design field for segments without a stored description', async () => {
        vi.mocked(useSubtitleContext).mockReturnValue({
            ...vi.mocked(useSubtitleContext)(),
            voiceDescription: 'warm narrator',
        } as unknown as ReturnType<typeof useSubtitleContext>);
        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={segments} />);

        fireEvent.click(screen.getByTitle('Regenerate this segment'));
        await waitFor(() => expect(ttsApi.generateSegment).toHaveBeenCalled());
        expect(vi.mocked(ttsApi.generateSegment).mock.calls[0][0].get('voice_description')).toBe('warm narrator');
    });

    it('keeps both changes when two segments are regenerated concurrently', async () => {
        const twoSegs = [
            segments[0],
            { index: 2, start_ms: 1000, end_ms: 2000, text: 'General Kenobi', audioUrl: 'http://api/audio-files/job_5/2.wav' },
        ] as SubtitleSegment[];
        const resolvers: Record<number, () => void> = {};
        vi.mocked(ttsApi.generateSegment).mockImplementation((fd: FormData) => {
            const idx = Number(fd.get('segment_index'));
            return new Promise(resolve => {
                resolvers[idx] = () => resolve({ audio_base64: '', audio_path: `data/audio-rendering/job_5/${idx}-new.wav` });
            });
        });
        let releaseFirstSave: () => void = () => undefined;
        updateJob.mockImplementationOnce(() => new Promise<void>(r => { releaseFirstSave = r; }));

        render(<JobReviewModal isOpen onClose={vi.fn()} jobId={5} jobName="job.srt" segments={twoSegs} />);
        const buttons = screen.getAllByTitle('Regenerate this segment');
        fireEvent.click(buttons[0]);
        fireEvent.click(buttons[1]);
        await waitFor(() => expect(Object.keys(resolvers)).toHaveLength(2));

        resolvers[1]();
        await waitFor(() => expect(updateJob).toHaveBeenCalledTimes(1));
        resolvers[2]();
        // The second save must wait for the first one (serialized writes).
        await new Promise(r => setTimeout(r, 0));
        expect(updateJob).toHaveBeenCalledTimes(1);

        releaseFirstSave();
        await waitFor(() => expect(updateJob).toHaveBeenCalledTimes(2));

        const lastSaved = updateJob.mock.calls[1][1].modified_segments as SubtitleSegment[];
        expect(lastSaved.map(s => s.audioUrl)).toEqual([
            'data/audio-rendering/job_5/1-new.wav',
            'data/audio-rendering/job_5/2-new.wav',
        ]);
    });
});

