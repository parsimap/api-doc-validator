// Loaded with `node --import` to report the CLI's peak resident memory on exit.
process.on('exit', () => {
  process.stderr.write(`\n[e2e] maxRSS_KB=${process.resourceUsage().maxRSS}\n`);
});
