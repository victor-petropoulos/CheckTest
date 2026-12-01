const rows = process.env.EA1_ROWS ? JSON.parse(process.env.EA1_ROWS) : [[1],[2]];
it.each(rows)('row %p', (row) => {
  expect(row).toBe(1);
});
