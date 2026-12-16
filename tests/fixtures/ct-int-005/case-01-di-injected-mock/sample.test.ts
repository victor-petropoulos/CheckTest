// Case 01 — DI-injected mock (known-noise case pinned by ADR-050).
//
// A collaborator is injected into a service as a `jest.fn()` double; the
// assertion reads the mock's return value. The collector recognizes the
// binding (`const find = jest.fn().mockReturnValue(...)`) and marks the
// assertion mock-dependent, so `mock_interception_unverified` count > 0.
//
// INPUT to collectAnalysis — not executed by jest (excluded via
// testPathIgnorePatterns) and not typechecked (tsconfig exclude).
import { expect, it, jest } from '@jest/globals';

type UserRecord = { name: string };
type FindUser = (id: string) => UserRecord | null;

class UserService {
  constructor(private readonly findUser: FindUser) {}

  nameOf(id: string): string | null {
    return this.findUser(id)?.name ?? null;
  }
}

it('uses the injected repository double', () => {
  const findUser = jest.fn<FindUser>().mockReturnValue({ name: 'Ada' });
  const service = new UserService(findUser);
  expect(findUser('u1')).toEqual({ name: 'Ada' });
  expect(service.nameOf('u1')).toBe('Ada');
});
