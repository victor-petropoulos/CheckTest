// WP3 task 8 regression fixture — CT-EXC-001 R6 classifications (TS).
// One declaration per expectation classification, so evaluateTests yields one
// row per class. INPUT to collectAnalysis only: ignored by jest and tsc.
import { expect, it } from '@jest/globals';

it('omitted expectation', () => {
  expect(() => {
    throw new Error('x');
  }).toThrow();
});

it('explicit base class', () => {
  expect(() => {
    throw new Error('x');
  }).toThrow(Error);
});

it('specific subclass', () => {
  expect(() => {
    throw new TypeError('x');
  }).toThrow(TypeError);
});

it('dynamic expectation', () => {
  const exc = pickException();
  expect(() => {
    throw exc;
  }).toThrow(exc);
});
