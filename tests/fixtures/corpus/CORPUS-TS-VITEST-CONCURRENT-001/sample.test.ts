import { it, expect } from 'vitest';
it.concurrent('c', async () => { expect(1).toBe(1); });
