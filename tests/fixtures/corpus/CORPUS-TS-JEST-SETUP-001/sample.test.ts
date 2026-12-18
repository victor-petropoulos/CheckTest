import { describe, it, expect, beforeEach } from '@jest/globals';
let x=0;
beforeEach(()=>{ x=1; expect(x).toBe(1); });
describe('s',()=>{ it('t',()=>{ expect(x).toBe(1); }); });
