import { it, expect, jest } from '@jest/globals';
it('mocks', () => { const fn = jest.fn(); fn(1); expect(fn).toHaveBeenCalledWith(1); });
