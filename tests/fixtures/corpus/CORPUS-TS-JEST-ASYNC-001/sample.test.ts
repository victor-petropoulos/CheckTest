import { it, expect } from '@jest/globals';
it('rejects', async () => { await expect(Promise.reject(new Error('x'))).rejects.toThrow('x'); });
