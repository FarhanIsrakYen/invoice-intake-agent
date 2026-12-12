import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { validateEnvironment } from './config/environment';
import { HealthModule } from './health/health.module';
import { InvoicesModule } from './modules/invoices/invoices.module';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }), HealthModule, InvoicesModule],
  controllers: [AppController],
})
export class AppModule {}
