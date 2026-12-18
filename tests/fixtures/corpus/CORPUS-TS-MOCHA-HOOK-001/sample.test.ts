import { describe, it, before } from 'mocha';
import { expect } from 'chai';
describe('m', ()=>{ let x=0; before(()=>{x=1;}); it('t', ()=>{ expect(x).to.equal(1); }); });
