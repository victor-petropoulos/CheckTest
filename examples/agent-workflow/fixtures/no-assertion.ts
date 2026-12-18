describe('logging', () => {
  it('calls the logger', () => {
    const logger = { log: (_msg: string) => undefined };
    logger.log('started');
  });
});
