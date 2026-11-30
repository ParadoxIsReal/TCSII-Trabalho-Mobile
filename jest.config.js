module.exports = {
  preset: 'jest-expo',
  testMatch: ['**/testes/**/*.test.[jt]s?(x)'],
  collectCoverageFrom: [
    'Aplicativo.tsx',
    'codigo-fonte/**/*.ts',
    'codigo-fonte/**/*.tsx',
    '!**/testes/**',
    '!codigo-fonte/**/tipos.ts',
  ],
  coverageThreshold: {
    global: {
      lines: 70,
      statements: 70,
    },
  },
};
