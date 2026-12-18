import { it } from '@jest/globals';
import { expectValidUser } from './helpers';

it('delegates its assertion to a shared helper', () => {
  expectValidUser('u1');
});
