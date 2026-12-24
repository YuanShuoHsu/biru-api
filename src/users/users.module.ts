import { Module } from '@nestjs/common';

import { AuthBatchService } from '../auth/auth-batch.service.js';
import { MailsModule } from '../mails/mails.module.js';

import { NameModerationService } from './name-moderation.service.js';
import { TwoFactorResetService } from './two-factor-reset.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [MailsModule],
  controllers: [UsersController],
  providers: [
    AuthBatchService,
    NameModerationService,
    TwoFactorResetService,
    UsersService,
  ],
  exports: [NameModerationService, UsersService],
})
export class UsersModule {}
