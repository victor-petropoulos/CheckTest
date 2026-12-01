describe('it each', () => {
  it.each([[1], [2]])('row %p', (row) => {
    expect(row).toBe(1);
  });
});
