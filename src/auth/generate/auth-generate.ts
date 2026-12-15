// npx @better-auth/cli generate --config src/auth/generate/auth-generate.ts --output src/auth/generate/auth-schema.ts

import { passkey } from '@better-auth/passkey';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { betterAuth } from 'better-auth/minimal';
import {
  admin as adminPlugin,
  organization,
  twoFactor,
} from 'better-auth/plugins';
import { db } from '../../db/index.js';
import * as schema from '../../db/schema/index.js';

export const auth = betterAuth({
  account: {
    accountLinking: {
      enabled: true,
      allowUnlinkingAll: false,
      trustedProviders: ['google'],
      updateUserInfoOnLink: true,
    },
  },
  deleteUser: {
    enabled: true,
  },
  advanced: {
    crossSubDomainCookies: {
      enabled: process.env.NODE_ENV === 'production',
      domain: '.birucoffee.com',
    },
  },
  appName: 'biru-api',
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema,
  }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
  },
  emailVerification: {
    autoSignInAfterVerification: true,
  },
  plugins: [
    adminPlugin(),
    organization({
      cancelPendingInvitationsOnReInvite: true,
      requireEmailVerificationOnInvitation: true,
      teams: {
        enabled: true,
        allowRemovingAllTeams: true,
      },
    }),
    twoFactor(),
    passkey(),
  ],
  rateLimit: {
    enabled: true,
  },
  session: {
    additionalFields: {
      loginMethod: {
        type: [...schema.loginMethods],
        required: false,
        input: false,
      },
    },
  },
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      mapProfileToUser: (profile) => {
        return {
          firstName: profile.given_name,
          lastName: profile.family_name,
        };
      },
      prompt: 'select_account',
    },
  },
  trustedOrigins: [process.env.NEXT_URL!, process.env.NEXT_ADMIN_URL!],
  user: {
    additionalFields: {
      bio: {
        type: 'string',
        required: false,
      },
      // birthDate: {
      //   type: 'date',
      //   required: true,
      // },
      emailSubscribed: {
        type: 'boolean',
        required: true,
        defaultValue: false,
      },
      firstName: {
        type: 'string',
        required: true,
      },
      // gender: {
      //   type: schema.gendersEnum.enumValues,
      //   required: true,
      //   defaultValue: schema.DEFAULT_GENDER,
      // },
      lang: {
        type: schema.languagesEnum.enumValues,
        required: true,
        defaultValue: schema.DEFAULT_LANGUAGE,
      },
      lastName: {
        type: 'string',
        required: false,
      },
      phoneNumber: {
        type: 'string',
        required: false,
      },
      phoneNumberVerified: {
        type: 'boolean',
        required: true,
        defaultValue: false,
        input: false,
      },
    },
  },
});
