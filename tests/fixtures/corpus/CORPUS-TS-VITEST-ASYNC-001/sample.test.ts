import { it, expect } from 'vitest';
it('async', async () => { await expect(Promise.resolve(3)).resolves.toBe(3); });
