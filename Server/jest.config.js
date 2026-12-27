export default {
  testEnvironment: 'node',
  testMatch: [
    '<rootDir>/test/api.test.js',
    '<rootDir>/test/metrics.test.js',
  ],
  transform: {},
  clearMocks: true,
  testTimeout: 10000,
};
