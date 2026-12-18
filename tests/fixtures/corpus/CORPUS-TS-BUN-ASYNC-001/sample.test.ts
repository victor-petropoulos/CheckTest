import { it, expect } from 'bun:test';
it('async', async () => { const v = await Promise.resolve(1); expect(v).toBe(1); });
