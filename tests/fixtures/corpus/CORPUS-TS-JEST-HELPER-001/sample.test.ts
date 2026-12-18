import { it, expect } from '@jest/globals';
function expectOk(v: unknown) { expect(v).toBeTruthy(); }
it('uses helper', () => { expectOk(1); });
