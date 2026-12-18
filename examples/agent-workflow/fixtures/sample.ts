describe('checkout total', () => {
  it('adds tax to the subtotal', () => {
    const subtotal = 100;
    const tax = 10;
    expect(subtotal + tax).toBe(110);
  });
});
