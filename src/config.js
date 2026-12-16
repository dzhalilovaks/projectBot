const path = require('node:path');
const testing = process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
if (!testing) require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
module.exports = {
  token: testing ? undefined : process.env.BOT_TOKEN,
  apiKey: testing ? undefined : process.env.OPENROUTER_API_KEY,
  model: testing ? undefined : process.env.LLM_MODEL,
  port: Number(process.env.PORT || 8080),
  publicUrl: process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 8080}`,
  dbPath: testing ? ':memory:' : path.resolve(__dirname, '../db/projects.sqlite'),
};
