import globals from 'globals';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const projectGlobals = {};
for (const file of readdirSync('js').filter((name) => name.endsWith('.js'))) {
  const source = readFileSync(join('js', file), 'utf8');
  const declarationPattern = /(?:^|[;\n])\s*(?:async\s+)?function\s+([\w$]+)\s*\(|(?:^|[;\n])\s*(const|let|var)\s+([\w$]+)\s*=/gm;
  for (const match of source.matchAll(declarationPattern)) {
    const name = match[1] || match[3];
    projectGlobals[name] = match[1] || match[2] === 'const' ? 'readonly' : 'writable';
  }
}

const testGlobals = Object.fromEntries(
  ['afterEach', 'describe', 'expect', 'it'].map((name) => [name, 'readonly']),
);

export default [
  {
    ignores: ['node_modules/**', 'coverage/**', '.vitest/**'],
  },
  {
    files: ['js/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...projectGlobals,
      },
    },
    rules: {
      'no-undef': 'error',
    },
  },
  {
    files: ['tests/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
        ...testGlobals,
      },
    },
    rules: {
      'no-undef': 'error',
    },
  },
];
