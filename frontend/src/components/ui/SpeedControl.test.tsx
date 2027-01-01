import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { SpeedControl } from './SpeedControl';

describe('SpeedControl', () => {
    it('offers inheritance and subtitle time only where they apply', () => {
        const { rerender } = render(<SpeedControl label="Speed" value={null} onChange={vi.fn()} />);
        expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Natural speed', 'Words per minute']);
        rerender(<SpeedControl label="Speed" value={null} onChange={vi.fn()} allowInherit allowFit />);
        expect(screen.getByLabelText('Speed')).toHaveValue('inherit');
        expect(screen.getAllByRole('option')).toHaveLength(4);
    });

    it('commits the typed rate once, within bounds', () => {
        const onChange = vi.fn();
        render(<SpeedControl label="Speed" value={{ mode: 'wpm', wpm: 150 }} onChange={onChange} />);
        const input = screen.getByLabelText('Speed (words per minute)');
        fireEvent.change(input, { target: { value: '1' } });
        fireEvent.change(input, { target: { value: '999' } });
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.blur(input);
        expect(onChange).toHaveBeenCalledExactlyOnceWith({ mode: 'wpm', wpm: 300 });
    });
});
