describe('shared lines', () => {
  const body = () => {
    const x = 1;
    expect(x).toBe(1);
  };

  it('a', body);
  it('b', body);
});
