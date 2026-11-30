const configuracaoExpo = require('eslint-config-expo/flat');

module.exports = [
  ...configuracaoExpo,
  {
    files: ['testes/**/*.test.*'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      'import/first': 'off',
    },
  },
  {
    ignores: ['coverage/**', 'node_modules/**'],
  },
];
