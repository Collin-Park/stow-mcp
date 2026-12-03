#!/usr/bin/env node
// Typo guard (spec-link S241): a person who mistyped the name of the package gets the right lines and an error exit.
// The lines are a copy of install-lines.json of stow-mcp; a test compares them.
process.stderr.write(
  'You typed stow-mpc. The package is stow-mcp.\n' +
    'cd ~\n' +
    'npx stow-mcp@0.1.0 connect\n',
);
process.exitCode = 1;
