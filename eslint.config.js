import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'playwright-report', 'test-results'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  // Architectural boundary enforcement (plan section 04 & hybrid section 2)
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['../server/*', '../../server/*', '../../../server/*', '../api/*', '../../api/*'], message: 'Frontend src/ must never import server/ or api/ modules.' },
          ],
        },
      ],
    },
  },
  {
    files: ['shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react-dom', 'node:*', '../server/*', '../api/*', '../src/*'], message: 'shared/ must remain pure and environment-neutral.' },
          ],
        },
      ],
    },
  },
  {
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react-dom', '../app/*', '../features/*', '../profiles/*', '../engine/*', '../review/*', '../outputs/*', '../adapters/*'], message: 'domain/ must not import UI, browser adapters, profiles, or higher layers.' },
          ],
        },
      ],
    },
  },
  {
    files: ['src/engine/rules/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react-dom', '../../app/*', '../../features/*', '../../review/*', '../../outputs/*', '../../adapters/*'], message: 'engine/rules/ may only depend on domain contracts, engine helpers, and validated profile types.' },
          ],
        },
      ],
    },
  },
  {
    files: ['src/review/**/*.ts', 'src/outputs/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react-dom', '../app/*', '../features/*', '../adapters/*'], message: 'review/ and outputs/ must remain independent from React and browser adapters.' },
          ],
        },
      ],
    },
  },
  {
    files: ['src/features/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['../engine/*', '../../engine/*', '../profiles/*.json', '../../profiles/*.json'], message: 'UI components dispatch commands and render selectors; keep rules and profile JSON out of features/.' },
          ],
        },
      ],
    },
  },
);
