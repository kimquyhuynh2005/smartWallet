import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { buildOpenApiDocument, configureApp } from './app.setup';
import { RedisIoAdapter } from './realtime/redis-io.adapter';

async function bootstrap() {
  const nest = await NestFactory.create<NestExpressApplication>(AppModule);
  // behind a reverse proxy (Caddy): req.ip = the real client, so the per-IP auth rate limit is per visitor, not global
  if (process.env.TRUST_PROXY) nest.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
  const app = configureApp(nest);
  if (process.env.WS_REDIS_ADAPTER !== 'off') {
    // several API instances: a socket on instance B must still get events emitted on instance A
    const adapter = new RedisIoAdapter(app);
    adapter.connect();
    app.useWebSocketAdapter(adapter);
  }
  SwaggerModule.setup('api/docs', app, buildOpenApiDocument(app));
  await app.listen(Number(process.env.API_PORT ?? 3000), '0.0.0.0');
}
bootstrap();
