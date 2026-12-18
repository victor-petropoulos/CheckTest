import { it, expect, vi } from 'vitest';
it('mocks', () => { const fn = vi.fn(); fn('x'); expect(fn).toHaveBeenCalledWith('x'); });
