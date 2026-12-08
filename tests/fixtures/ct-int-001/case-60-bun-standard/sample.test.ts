// Case 60 — bun:test standard assertions (runtime import from 'bun:test').
import { describe, expect, test } from 'bun:test';

describe('bun:test assertions', () => {
  test('adds two numbers', () => {
    expect(1 + 1).toBe(2);
  });

  test('compares objects', () => {
    expect({ a: 1 }).toEqual({ a: 1 });
    expect({ a: 1, b: 2 }).toMatchObject({ a: 1 });
  });
});
