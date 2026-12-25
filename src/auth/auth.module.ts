import { Module } from '@nestjs/common';

import { UsersModule } from '../users/users.module.js';

import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { LinkProvidersController } from './link-providers.controller.js';

@Module({
  imports: [UsersModule],
  controllers: [AuthController, LinkProvidersController],
  providers: [AuthService],
})
export class AuthModule {}
