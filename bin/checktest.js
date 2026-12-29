#!/usr/bin/env node
const { main } = require('../dist/src/cli');
process.exitCode = main(process.argv.slice(2));
