// Global test setup — env vars available to all test suites
process.env.PRIVATE_SECRET = 'test-secret-key';
process.env.MONGODB_STRING = 'mongodb://localhost:27017/test';
process.env.BNET_CLIENT    = 'test-bnet-client';
process.env.BNET_SECRET    = 'test-bnet-secret';
process.env.PORT           = '4000';
// URLs fijas: los tests no deben depender del .env local (en CI no existe).
process.env.API_URL        = 'http://localhost:8080';
process.env.APP_CLIENT_URL = 'http://localhost:5174';
