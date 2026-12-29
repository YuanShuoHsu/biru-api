# biru-api

## NestJS

```bash
# https://docs.nestjs.com/

nest new biru-api --strict
✨  We will scaffold your app in a few seconds..

✔ Which package manager would you ❤️  to use? pnpm
✔ Would you like to set up @nestjs/observe (distributed tracing, auto-correlated logs, metrics and alarms - free for 300k events/month, https://observe.nestjs.com)? No
✔ Which module system would you like to use? ESM (ESModules) [ with vitest ]
CREATE biru-api/.gitattributes (19 bytes)
CREATE biru-api/.oxlintrc.json (206 bytes)
CREATE biru-api/.prettierrc (52 bytes)
CREATE biru-api/README.md (7484 bytes)
CREATE biru-api/nest-cli.json (171 bytes)
CREATE biru-api/package.json (1408 bytes)
CREATE biru-api/tsconfig.build.json (170 bytes)
CREATE biru-api/tsconfig.json (601 bytes)
CREATE biru-api/vitest.config.e2e.ts (202 bytes)
CREATE biru-api/vitest.config.ts (349 bytes)
CREATE biru-api/src/app.controller.ts (277 bytes)
CREATE biru-api/src/app.module.ts (255 bytes)
CREATE biru-api/src/app.service.ts (142 bytes)
CREATE biru-api/src/main.ts (237 bytes)
CREATE biru-api/src/app.controller.spec.ts (623 bytes)
CREATE biru-api/test/app.e2e-spec.ts (731 bytes)

✔ Installation in progress... ☕

🚀  Successfully created project biru-api
👉  Get started with the following commands:

$ cd biru-api
$ pnpm run start


                          Thanks for installing Nest 🙏
                 Please consider donating to our open collective
                        to help us maintain this package.


               🍷  Donate: https://opencollective.com/nest
```

## Editor

```bash
# Visual Studio Code
# https://github.com/prettier/prettier-vscode
# https://marketplace.visualstudio.com/items?itemName=tombonnike.vscode-status-bar-format-toggle

# .vscode/settings.json
{
  "editor.codeActionsOnSave": {
    "source.fixAll.eslint": "always",
    "source.addMissingImports": "always",
    "source.organizeImports": "always"
  },
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "editor.formatOnSave": true
}
```

## CLI Plugin

```bash
# https://docs.nestjs.com/openapi/cli-plugin

{
  "collection": "@nestjs/schematics",
  "sourceRoot": "src",
  "compilerOptions": {
    "plugins": ["@nestjs/swagger"]
  }
}
```

## Controllers

```bash
# https://docs.nestjs.com/controllers

Hint
To quickly create a CRUD controller with built-in validation, you can use the CLI's CRUD generator: nest g resource [name].
```

## Configuration

```bash
# https://docs.nestjs.com/techniques/configuration

pnpm add @nestjs/config

# app.module.tsJS
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

@Module({
  imports: [ConfigModule.forRoot()],
})

export class AppModule {}
```

## validation

```bash
# https://docs.nestjs.com/techniques/validation

pnpm add class-validator class-transformer
```

## Task scheduling

```bash
# https://docs.nestjs.com/techniques/task-scheduling

pnpm add @nestjs/schedule
```

## Cookies

```bash
# https://docs.nestjs.com/techniques/cookies

pnpm add cookie-parser
pnpm add -D @types/cookie-parser

import * as cookieParser from 'cookie-parser';

app.use(cookieParser());
```

```bash
# https://docs.nestjs.com/techniques/http-module

pnpm add @nestjs/axios axios

@Module({
  imports: [HttpModule],
  providers: [CatsService],
})
export class CatsModule {}
```

## Authentication

```bash
# https://docs.nestjs.com/security/authentication
pnpm add @nestjs/jwt
```

## Encryption and Hashing

```bash
# https://docs.nestjs.com/security/encryption-and-hashing

pnpm add bcrypt
pnpm add -D @types/bcrypt
```

## Helmet

```bash
# https://docs.nestjs.com/security/helmet

pnpm add helmet

import helmet from 'helmet';

app.use(helmet());
```

## CORS

```bash
# https://docs.nestjs.com/security/cors

const app = await NestFactory.create(AppModule, {
  cors: {
    origin: 'https://biru-eight.vercel.app',
  },
});
```

## Rate Limiting

```bash
# https://docs.nestjs.com/security/rate-limiting

pnpm add @nestjs/throttler

app.module.ts

@Module({
  imports: [
     ThrottlerModule.forRoot({
      throttlers: [
        {
          ttl: 60000,
          limit: 10,
        },
      ],
    }),
  ],
})

export class AppModule {}
```

## Websockets

```bash
# https://docs.nestjs.com/websockets/gateways

pnpm add @nestjs/websockets @nestjs/platform-socket.io socket.io
```

## Swagger

```bash
# https://docs.nestjs.com/openapi/introduction

pnpm add @nestjs/swagger

import { NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  const config = new DocumentBuilder()
    .setTitle('Cats example')
    .setDescription('The cats API description')
    .setVersion('1.0')
    .addTag('cats')
    .build();
  const documentFactory = () => SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, documentFactory);

  await app.listen(process.env.PORT ?? 3000);
}

void bootstrap();

# http://localhost:3000/api
```

## Passport (authentication)

```bash
# https://docs.nestjs.com/recipes/passport
# https://www.passportjs.org/packages/passport-google-oauth20/

pnpm add @nestjs/passport passport passport-local
pnpm add -D @types/passport-local

pnpm add @nestjs/jwt passport-jwt
pnpm add -D @types/passport-jwt

pnpm add passport-google-oauth20
pnpm add -D @types/passport-google-oauth20
```

## Global prefix

```bash
# https://docs.nestjs.com/faq/global-prefix

const app = await NestFactory.create(AppModule);

app.setGlobalPrefix('api');
```

## uuid

```bash
# https://github.com/uuidjs/uuid

pnpm add uuid
```

## mailer

```bash
# https://www.npmjs.com/package/@nestjs-modules/mailer
# https://github.com/nest-modules/mailer
# https://nest-modules.github.io/mailer/docs/mailer.html

# https://www.npmjs.com/package/preview-email
# https://github.com/forwardemail/test-preview-emails-cross-browsers-ios-simulator-nodejs-javascript

# https://github.com/ActiveCampaign/postmark-templates

pnpm add @nestjs-modules/mailer nodemailer
pnpm add -D @types/nodemailer

pnpm add preview-email
```

## nestjs-i18n

```bash
# https://awesome-nestjs.com/components-and-libraries/internationalization.html
# https://www.npmjs.com/package/nestjs-i18n
# https://github.com/ToonvanStrijp/nestjs-i18n
# https://nestjs-i18n.com/

# https://nestjs-i18n.com/guides/mailer

pnpm add nestjs-i18n
```

## Better Auth

```bash
# https://www.better-auth.com/
# https://www.better-auth.com/docs/installation

pnpm add better-auth

# .env

BETTER_AUTH_SECRET=
BETTER_AUTH_URL=http://localhost:3001

# auth.ts

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "@/db"; // your drizzle instance

export const auth = betterAuth({
    database: drizzleAdapter(db, {
        provider: "pg", // or "mysql", "sqlite"
    }),
});

npx @better-auth/cli generate

npx @better-auth/cli migrate

# https://www.better-auth.com/docs/concepts/cli

pnpm dlx @better-auth/cli@latest init

import { betterAuth } from "better-auth";

export const auth = betterAuth({
  //...other options
  emailAndPassword: {
    enabled: true,
  },
  socialProviders: {
    github: {
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    },
  },
});

# https://www.better-auth.com/docs/integrations/nestjs
# https://github.com/ThallesP/nestjs-better-auth

pnpm add @thallesp/nestjs-better-auth

# main.ts

import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bodyParser: false, // Required for Better Auth
  });
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();

# app.module.ts

import { Module } from '@nestjs/common';
import { AuthModule } from '@thallesp/nestjs-better-auth';
import { auth } from "./auth"; // Your Better Auth instance

@Module({
  imports: [
    AuthModule.forRoot({ auth }),
  ],
})
export class AppModule {}

# https://www.better-auth.com/docs/concepts/database

# https://better-auth.com/docs/plugins/organization
```

## Drizzle ORM

```bash
# https://orm.drizzle.team/
# https://orm.drizzle.team/docs/get-started/postgresql-new
# https://orm.drizzle.team/docs/seed-overview
# https://fakerjs.dev/

pnpm add drizzle-orm pg dotenv
pnpm add -D drizzle-kit tsx @types/pg
pnpm add drizzle-seed
pnpm add -D @faker-js/faker
```
