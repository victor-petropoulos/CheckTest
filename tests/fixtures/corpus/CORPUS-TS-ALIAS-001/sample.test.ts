import { it } from 'vitest';
function expectSomething(v:any){ if(!v) throw new Error('x'); }
it('alias helper', ()=>{ expectSomething(true); });
