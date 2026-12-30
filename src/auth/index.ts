// https://www.better-auth.com/docs/authentication/email-password
// https://better-auth.com/docs/authentication/google
// https://better-auth.com/docs/authentication/line
// https://www.better-auth.com/docs/concepts/email
// https://www.better-auth.com/docs/concepts/rate-limit
// https://www.better-auth.com/docs/concepts/users-accounts
// https://better-auth.com/docs/concepts/oauth
// https://better-auth.com/docs/plugins/admin
// https://better-auth.com/docs/plugins/organization
// https://better-auth.com/docs/plugins/2fa
// https://better-auth.com/docs/plugins/passkey

import { Logger } from '@nestjs/common';

import { passkey } from '@better-auth/passkey';
import type { GenericEndpointContext } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { betterAuth } from 'better-auth/minimal';
import {
  admin as adminPlugin,
  multiSession,
  organization,
  twoFactor,
} from 'better-auth/plugins';
import { asc, eq, sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

import { authDb, runInAuthSavepoint } from './auth-transaction.js';
import { assertOrganizationDeletable } from './deletion-guards.js';
import { cancelExpiredInvitations } from './expired-invitations.js';
import { exportUserData } from './export-user-data.js';
import {
  asCoercedId,
  authHookState,
  createAuthHooks,
  passedNameStatus,
  writeAuditEvent,
} from './hooks.js';
import type { createAuthI18n } from './i18n.js';
import { LINE_PROVIDER_ID, lineProviders } from './line-login.js';
import { impersonatorLoginMethod, loginMethodOf } from './login-method.js';
import { assertKeepsOwner } from './owner-guards.js';
import { passkeyRelyingParty } from './passkey-relying-party.js';
import { ac, admin, member, owner } from './permissions.js';
import { signUpLanguage } from './sign-up-language.js';
import { twoFactorChallenge } from './two-factor-challenge.js';
import { normalizeUserFields, truncateNames } from './user-fields.js';

import type { Transaction } from '../attendance/attendance-audit.js';
import { statutoryLeaveTypeSeeds } from '../attendance/statutory-leave-types.js';

import { DINE_IN_MAX_TABLE_COUNT } from '../common/constants/dine-in.js';
import { IMAGE_DATA_URL_MAX_LENGTH } from '../common/constants/image.js';
import { PRODUCT_NAME } from '../common/constants/product.js';
import {
  AUTH_CLIENT_IP_HEADER,
  rateLimitEnabled,
} from '../common/trusted-proxy.js';
import { diffAuditRows } from '../common/utils/audit-diff.js';
import { isSupportedCurrency } from '../common/utils/currency.js';
import { isValidOpeningHours } from '../common/utils/opening-hours.js';
import { db } from '../db/index.js';
import * as schema from '../db/schema/index.js';
import { eraseOrderPersonalData } from '../orders/guest-personal-data.js';
import { newQrSecret } from '../orders/order-qr-token.js';
import type { CouponsService } from '../coupons/coupons.service.js';
import type { ImageStorageService } from '../images/image-storage.service.js';
import { isStorableImageDataUrl } from '../images/image-url.js';
import type { MailsService } from '../mails/mails.service.js';
import type { NameModerationService } from '../users/name-moderation.service.js';

const logger = new Logger('OrganizationAudit');
const signupCouponLogger = new Logger('SignupCoupons');
const providerAvatarLogger = new Logger('ProviderAvatar');
const userAuditLogger = new Logger('UserAudit');

const isAccountLinkPath = (context: GenericEndpointContext | null) =>
  !!context &&
  (context.path.startsWith('/callback/') ||
    context.path === '/link-social' ||
    context.path === '/sign-in/social');

// admin plugin 改 email 時不動 emailVerified，沒驗證過的信箱會算已驗證
// 不在這裡寄驗證信：autoSignInAfterVerification 會讓打錯的信箱的主人點信就登入這個帳號
// https://better-auth.com/docs/plugins/admin#api-method-admin-update-user
const withAdminEmailUnverified = async <T extends Record<string, unknown>>(
  data: T,
  context: GenericEndpointContext | null,
): Promise<T> => {
  if (
    context?.path !== '/admin/update-user' ||
    typeof data.email !== 'string' ||
    data.emailVerified !== undefined
  )
    return data;

  const userId = asCoercedId(
    (context.body as { userId?: unknown } | undefined)?.userId,
  );
  const current = userId
    ? await authDb().query.user.findFirst({
        where: eq(schema.user.id, userId),
        columns: { email: true },
      })
    : undefined;

  return !current || current.email === data.email
    ? data
    : { ...data, emailVerified: false };
};

const getInitialOrganization = async (userId: string) => {
  const membership = await authDb().query.member.findFirst({
    where: eq(schema.member.userId, userId),
    orderBy: [asc(schema.member.createdAt), asc(schema.member.id)],
    with: { organization: true },
  });

  return membership?.organization;
};

const REQUIRED_TEXT_FIELDS = [
  'name',
  'slug',
  'addressCountry',
  'addressLocality',
  'addressRegion',
  'streetAddress',
] as const;

// https://developers.google.com/maps/documentation/embed/embedding-map
const GOOGLE_MAPS_EMBED_URL =
  /^https:\/\/www\.google\.com\/maps\/embed(\/v1\/[a-z]+)?([?#][^\n]*)?$/;

const assertValidOrganizationInput = (data: Record<string, unknown>) => {
  for (const field of REQUIRED_TEXT_FIELDS) {
    const value = data[field];
    if (
      Object.hasOwn(data, field) &&
      (typeof value !== 'string' || !value.trim())
    )
      throw new APIError('BAD_REQUEST', {
        message: `${field} is required`,
      });
  }

  if (
    typeof data.openingHours === 'string' &&
    !isValidOpeningHours(data.openingHours)
  )
    throw new APIError('BAD_REQUEST', {
      message: 'openingHours must match "Mo-Fr 09:00-12:00,13:00-18:00"',
    });

  if (
    data.hasMap != null &&
    data.hasMap !== '' &&
    (typeof data.hasMap !== 'string' ||
      !GOOGLE_MAPS_EMBED_URL.test(data.hasMap))
  )
    throw new APIError('BAD_REQUEST', {
      message: 'hasMap must be a Google Maps embed URL',
    });

  if (Object.hasOwn(data, 'currency') && !isSupportedCurrency(data.currency))
    throw new APIError('BAD_REQUEST', {
      message: 'currency must be one the payment gateway accepts',
      code: 'UNSUPPORTED_CURRENCY',
    });

  const { dineInTableCount } = data;
  if (
    dineInTableCount != null &&
    (typeof dineInTableCount !== 'number' ||
      !Number.isInteger(dineInTableCount) ||
      dineInTableCount < 1 ||
      dineInTableCount > DINE_IN_MAX_TABLE_COUNT)
  )
    throw new APIError('BAD_REQUEST', {
      message: `dineInTableCount must be an integer from 1 to ${DINE_IN_MAX_TABLE_COUNT}`,
      code: 'INVALID_DINE_IN_TABLE_COUNT',
    });
};

const assertTeamNameNotBlank = (name: unknown) => {
  if (typeof name !== 'string' || !name.trim())
    throw new APIError('BAD_REQUEST', { message: 'name is required' });
};

// 識別碼直接組成網址與印出的 QR code，前台 proxy 也不處理含 . 的路徑
const ORGANIZATION_SLUG = /^(?=.*[a-zA-Z])[\p{L}\p{M}\p{N}_-]+$/u;

const assertSlugFormat = (slug: unknown) => {
  if (typeof slug !== 'string' || !ORGANIZATION_SLUG.test(slug))
    throw new APIError('BAD_REQUEST', {
      message:
        'slug must contain an English letter and only letters, numbers, hyphens and underscores',
      code: 'INVALID_ORGANIZATION_SLUG',
    });
};

const assertSlugAvailable = async (slug: unknown, organizationId?: string) => {
  if (typeof slug !== 'string') return;

  const previous = await authDb().query.organizationSlugHistory.findFirst({
    where: eq(schema.organizationSlugHistory.slug, slug),
    columns: { organizationId: true },
  });
  if (previous && previous.organizationId !== organizationId)
    throw new APIError('BAD_REQUEST', {
      message: 'Organization slug already taken',
      code: 'ORGANIZATION_SLUG_ALREADY_TAKEN',
    });
};

const IMAGE_FIELDS = { user: 'image', organization: 'logo' } as const;

const withStoredImage = async <T extends Record<string, unknown>>(
  imageStorage: ImageStorageService,
  kind: keyof typeof IMAGE_FIELDS,
  data: T,
): Promise<T> => {
  const field = IMAGE_FIELDS[kind];
  const image = data[field];
  if (typeof image !== 'string') return data;

  if (
    image === '' ||
    (image.length <= IMAGE_DATA_URL_MAX_LENGTH &&
      imageStorage.isAllowedUrl(kind, image))
  )
    return data;
  if (kind === 'user' && isStorableImageDataUrl(image))
    return { ...data, [field]: await imageStorage.storeDataUrl(kind, image) };

  throw new APIError('BAD_REQUEST', {
    code: 'INVALID_IMAGE',
    message:
      kind === 'user'
        ? `${field} must be the URL of an uploaded image or a png, jpeg or webp data URL of at most ${IMAGE_DATA_URL_MAX_LENGTH} characters`
        : `${field} must be the URL of an uploaded image`,
  });
};

// 登入服務換了頭像主機時只少一張頭像，不能擋下登入與註冊
const withoutForeignAvatar = <T extends Record<string, unknown>>(
  imageStorage: ImageStorageService,
  data: T,
  context: GenericEndpointContext | null,
): T => {
  if (
    !isAccountLinkPath(context) ||
    typeof data.image !== 'string' ||
    imageStorage.isAllowedUrl('user', data.image)
  )
    return data;

  providerAvatarLogger.warn(
    `Ignored provider avatar from ${URL.parse(data.image)?.host}`,
  );

  return { ...data, image: undefined };
};

const AUTH_RATE_LIMIT = { window: 10, max: 100 };

export const authDatabase = (database: typeof db | Transaction) =>
  drizzleAdapter(database, { provider: 'pg', schema });

const issueSignupCoupons = async (
  couponsService: CouponsService,
  userId: string,
) => {
  try {
    await couponsService.issueSignupCoupons(userId);
  } catch (error) {
    signupCouponLogger.error(error);
  }
};

export const createAuth = (
  mailsService: MailsService,
  couponsService: CouponsService,
  authI18n: ReturnType<typeof createAuthI18n>,
  imageStorage: ImageStorageService,
  nameModeration: Pick<NameModerationService, 'moderate'>,
) =>
  betterAuth({
    account: {
      accountLinking: {
        enabled: true,
        allowDifferentEmails: true,
        allowUnlinkingAll: false,
        trustedProviders: ['google', LINE_PROVIDER_ID],
        updateUserInfoOnLink: true,
      },
    },
    advanced: {
      // https://www.better-auth.com/docs/concepts/rate-limit
      ipAddress: { ipAddressHeaders: [AUTH_CLIENT_IP_HEADER] },
      crossSubDomainCookies: {
        enabled: process.env.NODE_ENV === 'production',
        domain: '.birucoffee.com',
      },
      // https://www.better-auth.com/docs/concepts/cookies
      cookiePrefix: process.env.COOKIE_PREFIX,
      // https://www.better-auth.com/docs/reference/options#backgroundtasks
      backgroundTasks: {
        handler: (promise) => {
          promise.catch(() => {});
        },
      },
    },
    appName: 'biru-api',
    databaseHooks: {
      account: {
        create: {
          // updateUserInfoOnLink 會在建立帳號後換掉頭像，換下的頭像要有異動紀錄，孤兒圖片清理才會保留 7 天
          before: async (account, context) => {
            if (!isAccountLinkPath(context)) return;

            try {
              authHookState().linkedUser = await runInAuthSavepoint(() =>
                authDb().query.user.findFirst({
                  where: eq(schema.user.id, account.userId),
                }),
              );
            } catch (error) {
              userAuditLogger.error('Failed to snapshot audit target', error);
            }
          },
          after: async (account) => {
            if (account.providerId === LINE_PROVIDER_ID)
              await issueSignupCoupons(couponsService, account.userId);
          },
        },
      },
      session: {
        create: {
          before: async (session, context) => {
            const organization = await getInitialOrganization(session.userId);
            // twoFactor 啟用、停用（含帶 session 的 verify-totp）以舊 session 為底換發，
            // 要沿用它的登入方式，否則 Google 登入的 session 不用密碼就會被記成 twoFactor
            const loginMethod =
              'loginMethod' in session
                ? session.loginMethod
                : session.impersonatedBy
                  ? impersonatorLoginMethod(context)
                  : await loginMethodOf(context, session.userId);

            return {
              data: {
                ...session,
                activeOrganizationId: organization?.id,
                loginMethod,
              },
            };
          },
        },
      },
      user: {
        create: {
          before: async (data, context) => {
            const input = isAccountLinkPath(context)
              ? truncateNames(data)
              : data;
            const lang = await signUpLanguage(context);
            // https://developers.google.com/identity/openid-connect/openid-connect#an-id-tokens-payload
            const nameModerationStatus = passedNameStatus(input.name);
            const named = nameModerationStatus
              ? { ...input, nameModerationStatus }
              : input;
            const user =
              isAccountLinkPath(context) &&
              !(typeof input.firstName === 'string' && input.firstName.trim())
                ? { ...named, firstName: input.name }
                : named;

            return {
              data: await withStoredImage(
                imageStorage,
                'user',
                withoutForeignAvatar(
                  imageStorage,
                  normalizeUserFields(
                    lang ? { ...user, lang } : user,
                    'create',
                  ),
                  context,
                ),
              ),
            };
          },
          after: async (user) => {
            if (user.emailVerified)
              await issueSignupCoupons(couponsService, user.id);
          },
        },
        update: {
          after: async (user, context) => {
            if (!isAccountLinkPath(context)) return;

            try {
              const state = authHookState();
              const before = state.linkedUser;
              if (before?.id !== user.id) return;
              state.linkedUser = user;

              await runInAuthSavepoint(() =>
                writeAuditEvent(context?.context.session?.user ?? user, {
                  target: { resource: 'user', id: user.id },
                  before,
                  fields: ['image'],
                }),
              );
            } catch (error) {
              userAuditLogger.error('Failed to write audit log', error);
            }
          },
          before: async (data, context) => {
            const input = isAccountLinkPath(context)
              ? truncateNames(data)
              : data;
            // UPDATE 的 SET 以更新前的列求值，所以比對的是資料庫裡目前的名稱；重新連結 Google 每次都會帶 name
            const normalized = normalizeUserFields(
              input.name === undefined
                ? input
                : {
                    ...input,
                    nameModerationStatus:
                      passedNameStatus(input.name) ??
                      sql`CASE WHEN ${schema.user.name} IS DISTINCT FROM ${input.name} THEN 'pending'::moderation_status ELSE ${schema.user.nameModerationStatus} END`,
                  },
              'update',
            );
            const user = await withAdminEmailUnverified(
              withoutForeignAvatar(imageStorage, normalized, context),
              context,
            );
            if (user.phoneNumber === undefined)
              return {
                data: await withStoredImage(imageStorage, 'user', user),
              };

            return {
              data: await withStoredImage(imageStorage, 'user', {
                ...user,
                ...(user.phoneNumberVerified === undefined && {
                  phoneNumberVerified: false,
                }),
              }),
            };
          },
        },
      },
    },
    database: authDatabase(db),
    emailAndPassword: {
      customSyntheticUser: ({ coreFields, additionalFields, id }) => ({
        ...coreFields,
        role: 'user',
        banned: false,
        banReason: null,
        banExpires: null,
        ...additionalFields,
        id,
      }),
      enabled: true,
      onExistingUserSignUp: async ({ user }, request) => {
        await mailsService.onExistingUserSignUp({ user }, request);
      },
      onPasswordReset: async ({ user }, request) => {
        await mailsService.onPasswordReset({ user }, request);
      },
      requireEmailVerification: true,
      // https://better-auth.com/docs/reference/options#emailandpassword
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url, token }, request) => {
        await mailsService.sendResetPassword({ user, url, token }, request);
      },
    },
    emailVerification: {
      afterEmailVerification: async (user, request) => {
        await issueSignupCoupons(couponsService, user.id);
        await mailsService.afterEmailVerification(
          {
            user,
          },
          request,
        );
      },
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url, token }, request) => {
        await mailsService.sendVerificationEmail({ user, url, token }, request);
      },
    },
    hooks: createAuthHooks(authI18n.localizeError, nameModeration),
    // https://better-auth.com/docs/reference/options#onapierror
    // 少了 oauth 參數，前台不會顯示錯誤
    onAPIError: {
      errorURL: `${process.env.NEXT_URL}/auth/sign-in?oauth=google`,
    },
    plugins: [
      adminPlugin(),
      twoFactor({
        issuer: PRODUCT_NAME,
        otpOptions: {
          sendOTP: async ({ user, otp }, ctx) => {
            await mailsService.sendTwoFactorOtp({ user, otp }, ctx?.request);
          },
        },
      }),
      twoFactorChallenge(),
      multiSession(),
      passkey({
        ...passkeyRelyingParty([
          process.env.NEXT_URL,
          process.env.NEXT_ADMIN_URL,
        ]),
        rpName: PRODUCT_NAME,
        authenticatorSelection: { userVerification: 'required' },
      }),
      organization({
        ac,
        allowUserToCreateOrganization: (user) => user.role === 'admin',
        cancelPendingInvitationsOnReInvite: true,
        organizationHooks: {
          afterCreateOrganization: async ({ organization }) => {
            try {
              await authDb().transaction(async (tx) => {
                await tx
                  .insert(schema.menu)
                  .values({
                    id: uuidv4(),
                    organizationId: organization.id,
                    name: Object.fromEntries(
                      schema.languagesEnum.enumValues.map((language) => [
                        language,
                        organization.name,
                      ]),
                    ),
                  })
                  .onConflictDoNothing();
                await tx
                  .insert(schema.organizationQrSecret)
                  .values({
                    organizationId: organization.id,
                    secret: newQrSecret(),
                  })
                  .onConflictDoNothing();
                await tx
                  .insert(schema.attendanceLeaveType)
                  .values(statutoryLeaveTypeSeeds(organization.id))
                  .onConflictDoNothing();
              });
            } catch (error) {
              await authDb()
                .delete(schema.organization)
                .where(eq(schema.organization.id, organization.id));

              throw new APIError('INTERNAL_SERVER_ERROR', {
                message: 'Failed to seed the organization defaults',
                cause: error,
              });
            }
          },
          beforeRemoveMember: ({ member }) => assertKeepsOwner(member.id),
          beforeUpdateMemberRole: async ({ member, newRole }) => {
            if (!newRole.split(',').includes('owner'))
              await assertKeepsOwner(member.id);
          },
          beforeCreateInvitation: async ({ invitation, organization }) => {
            await cancelExpiredInvitations(organization.id, invitation.email);
          },
          beforeCreateTeam: async ({ team }) => {
            assertTeamNameNotBlank(team.name);
          },
          beforeUpdateTeam: async ({ updates }) => {
            if (updates.name !== undefined)
              assertTeamNameNotBlank(updates.name);
          },
          beforeDeleteOrganization: ({ organization: target }) =>
            assertOrganizationDeletable(target.id),
          beforeCreateOrganization: async ({ organization: data }) => {
            assertValidOrganizationInput(data);
            assertSlugFormat(data.slug);
            await assertSlugAvailable(data.slug);

            return {
              data: await withStoredImage(imageStorage, 'organization', data),
            };
          },
          beforeUpdateOrganization: async ({ organization: data, member }) => {
            const current = await authDb().query.organization.findFirst({
              where: eq(schema.organization.id, member.organizationId),
            });

            assertValidOrganizationInput(data);

            authHookState().snapshot = current;

            if (
              current &&
              data.slug !== undefined &&
              data.slug !== current.slug
            ) {
              assertSlugFormat(data.slug);
              await assertSlugAvailable(data.slug, current.id);
              await authDb()
                .insert(schema.organizationSlugHistory)
                .values({
                  id: uuidv4(),
                  slug: current.slug,
                  organizationId: current.id,
                })
                .onConflictDoNothing();
            }

            return {
              data: await withStoredImage(imageStorage, 'organization', data),
            };
          },
          afterUpdateOrganization: async ({
            organization: updated,
            user,
            member,
          }) => {
            const before = authHookState().snapshot;
            if (!updated) return;

            const after = await authDb().query.organization.findFirst({
              where: eq(schema.organization.id, member.organizationId),
            });
            if (!after) return;

            const changes = diffAuditRows(before, after);
            if (!Object.keys(changes).length) return;

            try {
              await runInAuthSavepoint(() =>
                authDb().insert(schema.auditLog).values({
                  id: uuidv4(),
                  actorId: user.id,
                  actorName: user.name,
                  actorEmail: user.email,
                  organizationId: member.organizationId,
                  resource: 'organization',
                  resourceId: member.organizationId,
                  resourceLabel: after.name,
                  ancestorIds: [],
                  action: 'update',
                  changes,
                }),
              );
            } catch (error) {
              logger.error('Failed to write audit log', error);
            }
          },
        },
        requireEmailVerificationOnInvitation: true,
        roles: { owner, admin, member },
        schema: {
          member: {
            additionalFields: {
              showcase: {
                type: 'boolean',
                required: false,
                defaultValue: false,
                input: false,
              },
              joinedAsPlatformAdmin: {
                type: 'boolean',
                required: false,
                defaultValue: false,
                input: false,
              },
            },
          },
          organization: {
            additionalFields: {
              // https://schema.org/PostalAddress
              addressCountry: {
                type: 'string',
                required: true,
              },
              addressLocality: {
                type: 'string',
                required: true,
              },
              addressRegion: {
                type: 'string',
                required: true,
              },
              extendedAddress: {
                type: 'string',
                required: false,
              },
              postalCode: {
                type: 'string',
                required: false,
              },
              streetAddress: {
                type: 'string',
                required: true,
              },

              // https://schema.org/LocalBusiness
              hasMap: {
                type: 'string',
                required: false,
              },
              openingHours: {
                type: 'string',
                required: false,
              },
              telephone: {
                type: 'string',
                required: false,
              },

              currency: {
                type: 'string',
                required: false,
              },

              // 停業／復業只走平台管理員端點，店家不能經由 organization.update 自行改
              closedAt: {
                type: 'date',
                required: false,
                input: false,
              },
              dineInTableCount: {
                type: 'number',
                required: false,
              },
            },
          },
        },
        async sendInvitationEmail(
          { id, email, role, organization, inviter },
          request,
        ) {
          await mailsService.sendInvitationEmail(
            { id, email, role, organization, inviter },
            request,
          );
        },
        teams: {
          enabled: true,
          allowRemovingAllTeams: true,
        },
      }),
      exportUserData(),
      authI18n.plugin,
    ],
    rateLimit: {
      enabled: true,
      window: AUTH_RATE_LIMIT.window,
      max: AUTH_RATE_LIMIT.max,
      customRules: {
        '/two-factor/send-otp': { window: 60, max: 3 },
        '/**': (_request, rule) =>
          rateLimitEnabled() || rule.max < AUTH_RATE_LIMIT.max ? rule : false,
      },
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
      ...lineProviders(),
    },
    trustedOrigins: [process.env.NEXT_URL!, process.env.NEXT_ADMIN_URL!],
    user: {
      additionalFields: {
        bio: {
          type: 'string',
          required: false,
        },
        birthDate: {
          type: 'date',
          required: false,
        },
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
        leaderboardConsentAt: {
          type: 'date',
          required: false,
          input: false,
        },
        leaderboardDisplay: {
          type: schema.leaderboardDisplayEnum.enumValues,
          required: true,
          defaultValue: 'anonymous',
          input: false,
        },
        leaderboardNickname: {
          type: 'string',
          required: false,
          input: false,
        },
        leaderboardNicknameMemberAvatar: {
          type: 'boolean',
          required: true,
          defaultValue: false,
          input: false,
        },
        leaderboardNicknameModerationStatus: {
          type: schema.moderationStatusEnum.enumValues,
          required: true,
          defaultValue: 'pending',
          input: false,
        },
        nameModerationStatus: {
          type: schema.moderationStatusEnum.enumValues,
          required: true,
          defaultValue: 'pending',
          input: false,
        },
        // 未來物流需要 https://better-auth.com/docs/plugins/phone-number
        phoneNumber: {
          type: 'string',
          required: false,
        },
        // input: false 讓前端無法自行寫入；只有 phone-number plugin 的驗證流程能設為 true
        phoneNumberVerified: {
          type: 'boolean',
          required: true,
          defaultValue: false,
          input: false,
        },
      },
      changeEmail: {
        enabled: true,
        sendChangeEmailConfirmation: async (
          { user, newEmail, url, token },
          request,
        ) => {
          await mailsService.sendChangeEmailConfirmation(
            { user, newEmail, url, token },
            request,
          );
        },
      },
      deleteUser: {
        enabled: true,
        deleteTokenExpiresIn: 60 * 60,
        sendDeleteAccountVerification: async (
          {
            user,
            url,
            token,
          }: {
            user: { email: string; name: string };
            url: string;
            token: string;
          },
          request?: Request,
        ) => {
          await mailsService.sendDeleteAccountVerification(
            { user, url, token },
            request,
          );
        },
        // https://www.better-auth.com/docs/concepts/users-accounts#delete-user
        beforeDelete: async (user) => {
          await eraseOrderPersonalData(authDb(), new Date(), [
            eq(schema.order.userId, user.id),
          ]);
        },
      },
    },
    // https://better-auth.com/docs/reference/options#verification
    // 過期的 OAuth state 被清掉後讀不到 errorCallbackURL，從後台登入會被導到前台；過期資料由每日清理排程刪除
    verification: { disableCleanup: true },
  });

export type Auth = ReturnType<typeof createAuth>;
