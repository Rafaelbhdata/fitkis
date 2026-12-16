const nextJest = require('next/jest')

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files
  dir: './',
})

// Add any custom config to be passed to Jest
const customJestConfig = {
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testEnvironment: 'jest-environment-jsdom',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
    // Stub next/server so route files can be imported in jsdom tests without
    // requiring the Fetch API (NextRequest extends Request at class-def time).
    '^next/server$': '<rootDir>/__mocks__/next-server.js',
  },
  // `legacy/` queda fuera igual que en tsconfig: son las rutas del paciente
  // congeladas tras el pivote a portal-only. Sus tests referencian módulos
  // que ya se movieron, así que fallaban en cada corrida y mantenían `npm
  // test` en rojo permanente.
  testPathIgnorePatterns: [
    '<rootDir>/node_modules/',
    '<rootDir>/.next/',
    '<rootDir>/legacy/',
  ],
}

// createJestConfig is exported this way to ensure that next/jest can load the Next.js config which is async
module.exports = createJestConfig(customJestConfig)
