import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useSubtitleGeneration } from './useSubtitleGeneration';
import { SubtitleProvider, useSubtitleContext } from '../context/SubtitleContext';
import type { SubtitleSegment } from '../context/SubtitleContext';
import { useGlobalContext } from '../../../context/GlobalContext';
import { useJobArchive } from '../../../hooks/useJobArchive';
import { ttsApi } from '../../../services/ttsApi';
import { jobsApi } from '../../../services/jobsApi';
import type { Job } from '../../../hooks/useJobArchive';
import { showConfirm, showToast } from '../../../utils/uiEvents';

vi.mock('../../../context/GlobalContext');
vi.mock('../../../hooks/useJobArchive');
vi.mock('../../../services/apiClient', () => ({ API_BASE_URL: 'http://api' }));
vi.mock('../../../services/jobsApi', () => ({ jobsApi: { relinkAudio: vi.fn() } }));
vi.mock('../../../services/ttsApi', () => ({
    ttsApi: { submitGenerationTask: vi.fn(), taskStreamUrl: (id: string) => id, getActiveTask: vi.fn() },
}));
vi.mock('../../../utils/uiEvents', () => ({ showConfirm: vi.fn(), showToast: vi.fn() }));

class FakeEventSource {
    static last: FakeEventSource;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    close = vi.fn();
    constructor() { FakeEventSource.last = this; }
    emit(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

const wrapper = ({ children }: { children: ReactNode }) => <SubtitleProvider>{children}</SubtitleProvider>;

describe('useSubtitleGeneration persistence', () => {
    const updateJob = vi.fn();
    const saveJobDraft = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        sessionStorage.clear();
        vi.mocked(jobsApi.relinkAudio).mockRejectedValue(new Error('not mocked'));
        vi.stubGlobal('EventSource', FakeEventSource);
        URL.createObjectURL = vi.fn(() => 'blob:x');
        vi.mocked(useGlobalContext).mockReturnValue({
            voices: [{ id: 'v', name: 'V' }], models: [], isProcessing: false,
            setIsProcessing: vi.fn(), setAudioUrl: vi.fn(),
        } as unknown as ReturnType<typeof useGlobalContext>);
        saveJobDraft.mockResolvedValue({ id: 5 });
        updateJob.mockResolvedValue({ id: 5 });
        vi.mocked(useJobArchive).mockReturnValue({ saveJobDraft, updateJob } as unknown as ReturnType<typeof useJobArchive>);
        vi.mocked(ttsApi.submitGenerationTask).mockResolvedValue({ task_id: 't' });
        vi.mocked(showConfirm).mockResolvedValue(true);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('keeps saved WAV paths after generation and clears them only for a confirmed full replacement', async () => {
        const { result } = renderHook(() => ({ gen: useSubtitleGeneration(), ctx: useSubtitleContext() }), { wrapper });
        act(() => {
            result.current.ctx.setSubtitleFile(new File(['x'], 'a.srt'));
            result.current.ctx.setSelectedVoiceId('v');
            result.current.ctx.setSubtitleSegments([1, 2].map(i => ({ index: i, start_ms: 0, end_ms: 1, text: `t${i}` })));
        });
        await act(() => result.current.gen.handleGenerate());

        const seg = (i: number) => ({
            index: i, text: `t${i}`, audio_b64: 'QUFB', audio_path: `data/audio-rendering/a_5/${i}.wav`,
            voice_id: 'v', model_name: 'm', language: 'English',
        });
        act(() => FakeEventSource.last.emit({ type: 'progress', new_segments: [seg(1)] }));
        act(() => FakeEventSource.last.emit({ type: 'complete', audioUrl: '/outputs/a.mp3', new_segments: [seg(2)] }));

        // The stale pre-generation segments must not be written over the backend's save.
        expect(saveJobDraft).toHaveBeenCalledTimes(1);
        expect(updateJob).not.toHaveBeenCalled();

        await act(async () => { await result.current.ctx.saveJobDraft('x', undefined, undefined, true); });
        const saved = updateJob.mock.calls[0][1].modified_segments as SubtitleSegment[];
        expect(saved.map(s => s.audioUrl)).toEqual(['data/audio-rendering/a_5/1.wav', 'data/audio-rendering/a_5/2.wav']);

        await act(() => result.current.gen.handleGenerate());
        const cleared = updateJob.mock.calls[1][1].modified_segments as SubtitleSegment[];
        expect(cleared.map(s => s.audioUrl)).toEqual([null, null]);
    });

    const archived = (audioUrl?: string) => ({
        id: 116, original_filename: 'a.srt', voice_id: 'v', model_name: 'm',
        modified_segments: [{ index: 1, start_ms: 0, end_ms: 1, text: 't', audioUrl }],
    } as unknown as Job);

    it('loads the relinked job instead of the stale archive copy', async () => {
        vi.mocked(jobsApi.relinkAudio).mockResolvedValue({
            job: archived('data/audio-rendering/a_116/1.wav'), relinked: [1], missing: [], silent: [1],
        });
        const { result } = renderHook(() => useSubtitleContext(), { wrapper });
        await act(() => result.current.loadJobSegments(archived()));
        expect(result.current.subtitleSegments[0].audioUrl).toBe('http://api/audio-files/a_116/1.wav');
        expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Recovered 1'), 'success');
        expect([...result.current.audioIssues.silent]).toEqual([1]);

        // Another job must not inherit these issues.
        act(() => result.current.setLoadedJobId(7));
        expect(result.current.audioIssues.silent.size).toBe(0);
    });

    it('recovers audio on demand without replacing unsaved edits', async () => {
        const { result } = renderHook(() => useSubtitleContext(), { wrapper });
        const seg = (index: number, text: string, audioUrl?: string) => ({ index, start_ms: 0, end_ms: 1, text, audioUrl });
        act(() => {
            result.current.setLoadedJobId(116);
            result.current.setSubtitleSegments([seg(1, 'same'), seg(2, 'edited'), seg(3, 'kept', 'http://api/audio-files/x/3.wav?v=9')]);
        });
        const path = (i: number) => `data/audio-rendering/a_116/${i}.wav`;
        vi.mocked(jobsApi.relinkAudio).mockResolvedValue({
            job: { ...archived(), modified_segments: [seg(1, 'same', path(1)), seg(2, 'before', path(2)), seg(3, 'kept', path(3))] },
            relinked: [1, 2], missing: [], silent: [],
        });
        await act(() => result.current.checkJobAudio(116, true));

        expect(result.current.subtitleSegments.map(s => s.audioUrl)).toEqual([
            'http://api/audio-files/a_116/1.wav', undefined, 'http://api/audio-files/x/3.wav?v=9',
        ]);
        expect([...result.current.audioIssues.missing]).toEqual([2]);
    });

    it('still loads the job when relinking fails', async () => {
        vi.mocked(jobsApi.relinkAudio).mockRejectedValue(new Error('offline'));
        const { result } = renderHook(() => useSubtitleContext(), { wrapper });
        await act(() => result.current.loadJobSegments(archived()));
        expect(result.current.loadedJobId).toBe(116);
        expect(result.current.subtitleSegments).toHaveLength(1);
        expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error');
    });
});
