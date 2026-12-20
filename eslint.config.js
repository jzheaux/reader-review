import js from '@eslint/js';
import globals from 'globals';

export default [
  js.configs.recommended,
  { files: ['bin/**', 'src/**', 'test/**', '*.js'], languageOptions: { globals: globals.node } },
  { files: ['worker/**'], languageOptions: { globals: globals['shared-node-browser'] } },
];
