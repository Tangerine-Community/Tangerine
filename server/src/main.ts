import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { NestExpressApplication } from '@nestjs/platform-express';
const expressAppBootstrap = require('./express-app');

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const httpAdapter = app.getHttpAdapter();
  const expressInstance = httpAdapter.getInstance()
  await expressAppBootstrap(expressInstance)
  // Blocking on purpose: a site is never served half-upgraded. Output and failures go to the log.
  await require('./upgrade/run-pending-upgrades.js').runAtStartup()
  await app.listen(80);
}
bootstrap();
