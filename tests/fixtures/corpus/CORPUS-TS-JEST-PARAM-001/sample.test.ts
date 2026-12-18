import { it, expect } from '@jest/globals';
it.each([[1,1],[2,2]])('eq %i', (a,b) => { expect(a).toBe(b); });
