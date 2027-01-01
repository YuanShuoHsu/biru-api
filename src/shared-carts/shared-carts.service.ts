import { randomInt, randomUUID } from 'node:crypto';

import { HttpException, Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { I18nContext } from 'nestjs-i18n';

import { isUniqueViolation } from '../common/utils/pg-errors.js';
import {
  getOrganizationIdBySlug,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { languagesEnum, type Language } from '../db/schema/enums.js';
import { order, type Order, type OrderMode } from '../db/schema/orders.js';
import { organization, type Organization } from '../db/schema/organizations.js';
import {
  SHARED_CART_ANIMAL_AVATARS,
  sharedCart,
  sharedCartItem,
  sharedCartParticipant,
  type SharedCartAnimalAvatar,
  type SharedCartAvatar,
  type SharedCartParticipant,
  type SharedCartParticipantStatus,
} from '../db/schema/shared-carts.js';
import { session, user, type ModerationStatus } from '../db/schema/users.js';
import { findTableNumbers } from '../dining-tables/table-numbers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import {
  SHARED_CART_UPDATED_EVENT,
  type SharedCartUpdatedEvent,
} from '../events/shared-cart-updated.event.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import type { CreateOrderItemDto } from '../orders/dto/create-order.dto.js';
import { badRequestError as orderBadRequestError } from '../orders/order-errors.js';
import {
  availableAtFor,
  OrderPricingService,
  unavailableReasonOf,
} from '../orders/order-pricing.service.js';
import { assertDriveThruAvailable } from '../orders/drive-thru.js';
import { verifyOrderQrSession } from '../orders/order-qr-token.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import { assertCanOrder } from '../orders/trial-orders.js';

import {
  SHARED_CART_MAX_ITEMS,
  SHARED_CART_NICKNAME_MAX_LENGTH,
  UNPRINTABLE_CHARACTERS,
  type AddSharedCartItemsDto,
  type CreateSharedCartDto,
  type JoinSharedCartDto,
  type SharedCartProfileDto,
} from './dto/shared-cart.dto.js';
import type {
  SharedCartAddItemsResponseDto,
  SharedCartResponseDto,
} from './dto/shared-cart-response.dto.js';
import {
  badRequestError,
  conflictError,
  forbiddenError,
  notFoundError,
  type SharedCartErrorCode,
} from './shared-cart-errors.js';
import {
  issueSharedCartParticipant,
  issueSharedCartSocketToken,
  newSharedCartDeviceKey,
  sharedCartParticipantCookie,
  verifySharedCartParticipant,
  verifySharedCartSocketToken,
  type IssuedSharedCartParticipant,
} from './shared-cart-participant-token.js';

export const SHARED_CART_MAX_PARTICIPANTS = 20;
export const SHARED_CART_MAX_PENDING = 5;
export const SHARED_CART_MAX_PER_STORE = 3_000;
export const SHARED_CART_TTL_MS = 2 * 60 * 60 * 1000;
export const SHARED_CART_REQUEST_TTL_MS = 10 * 60 * 1000;
export const SHARED_CART_CHECKOUT_LOCK_MS = 2 * 60 * 1000;
export const SHARED_CART_CHECKOUT_MAX_MS = 10 * 60 * 1000;
export const SHARED_CART_CHECKOUT_COOLDOWN_MS = 2 * 60 * 1000;
const CODE_ATTEMPTS = 10;

type SharedCartUser = {
  id: string;
  name: string;
  nameModerationStatus: ModerationStatus;
  sessionId: string;
};

type Org = Pick<
  Organization,
  | 'closedAt'
  | 'comingSoon'
  | 'currency'
  | 'driveThruEnabled'
  | 'id'
  | 'openingDate'
> & { qrSecret: string };
type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];
type DeviceRow = {
  mode: OrderMode;
  participantId: string;
  requestedAt: Date;
  sharedCartId: string;
  status: SharedCartParticipantStatus;
};
type Device = { active?: DeviceRow; pending?: DeviceRow };

export type SharedCartCookies = Record<string, unknown> | undefined;

export type SharedCartResult = {
  cart: SharedCartResponseDto;
  issued: IssuedSharedCartParticipant;
};

type SharedCartRejectedItem = SharedCartAddItemsResponseDto['rejected'][number];

export type SharedCartAddItemsResult = {
  cart: SharedCartAddItemsResponseDto;
  issued: IssuedSharedCartParticipant;
};

export const sharedCartCode = () =>
  randomInt(0, 10_000).toString().padStart(4, '0');

type SharedCartPerson = Pick<SharedCartParticipant, 'avatar' | 'nickname'>;

const anonymousNickname = (animal: SharedCartAnimalAvatar, lang?: Language) => {
  const i18n = I18nContext.current<I18nTranslations>();
  if (!i18n) return animal;
  const options = lang && { lang };
  return i18n.t('common.sharedCarts.anonymousNickname', {
    ...options,
    args: { animal: i18n.t(`common.sharedCarts.avatars.${animal}`, options) },
  });
};

const isAnonymousNickname = (nickname: string) => {
  const unnumbered = nickname.replace(/ \d+$/, '');
  return SHARED_CART_ANIMAL_AVATARS.some((animal) =>
    languagesEnum.enumValues.some(
      (lang) => anonymousNickname(animal, lang) === unnumbered,
    ),
  );
};

const randomAnimal = (others: SharedCartPerson[]) => {
  const unused = SHARED_CART_ANIMAL_AVATARS.filter((animal) =>
    others.every(
      ({ avatar, nickname }) =>
        avatar !== animal && nickname !== anonymousNickname(animal),
    ),
  );
  const animals = unused.length ? unused : SHARED_CART_ANIMAL_AVATARS;
  return animals[randomInt(animals.length)];
};

const uniqueAnonymousNickname = (
  avatar: SharedCartAvatar,
  others: SharedCartPerson[],
) => {
  const name = anonymousNickname(
    avatar === 'member' ? randomAnimal(others) : avatar,
  );
  const taken = new Set(others.map(({ nickname }) => nickname));
  let unique = name;
  for (let number = 2; taken.has(unique); number++)
    unique = `${name} ${number}`;
  return unique;
};

const anonymousAvatar = sql<SharedCartAnimalAvatar>`case when ${sharedCartParticipant.avatar} = 'member' then (${sql.raw(
  `array['${SHARED_CART_ANIMAL_AVATARS.join("','")}']`,
)}::shared_cart_avatar[])[1 + (hashtext(${sharedCartParticipant.id}) & 2147483647) % ${sql.raw(String(SHARED_CART_ANIMAL_AVATARS.length))}] else ${sharedCartParticipant.avatar} end`;

const liveSessionOf = () =>
  and(
    eq(session.id, sharedCartParticipant.sessionId),
    gt(session.expiresAt, new Date()),
  );

const activeSince = (now = Date.now()) => new Date(now - SHARED_CART_TTL_MS);
const requestedSince = (now = Date.now()) =>
  new Date(now - SHARED_CART_REQUEST_TTL_MS);

const requestExpiresAt = ({ requestedAt }: { requestedAt: Date }) =>
  new Date(requestedAt.getTime() + SHARED_CART_REQUEST_TTL_MS);

const checkoutLockedSince = () =>
  new Date(Date.now() - SHARED_CART_CHECKOUT_LOCK_MS);

const checkoutStartedSince = () =>
  new Date(Date.now() - SHARED_CART_CHECKOUT_MAX_MS);

type CheckoutState = {
  checkoutLockedAt: Date | null;
  checkoutParticipantId: string | null;
  checkoutStartedAt: Date | null;
};

const liveCheckout = ({
  checkoutLockedAt,
  checkoutParticipantId,
  checkoutStartedAt,
}: CheckoutState) =>
  checkoutLockedAt &&
  checkoutParticipantId &&
  checkoutStartedAt &&
  checkoutLockedAt > checkoutLockedSince() &&
  checkoutStartedAt > checkoutStartedSince()
    ? {
        lockedUntil: new Date(
          Math.min(
            checkoutLockedAt.getTime() + SHARED_CART_CHECKOUT_LOCK_MS,
            checkoutStartedAt.getTime() + SHARED_CART_CHECKOUT_MAX_MS,
          ),
        ),
        participantId: checkoutParticipantId,
      }
    : null;

const checkoutStartFor = ({ checkoutStartedAt }: CheckoutState, now: Date) =>
  checkoutStartedAt &&
  checkoutStartedAt.getTime() >
    now.getTime() -
      SHARED_CART_CHECKOUT_MAX_MS -
      SHARED_CART_CHECKOUT_COOLDOWN_MS
    ? checkoutStartedAt
    : now;

const isLiveParticipant = (now = Date.now()) =>
  or(
    eq(sharedCartParticipant.status, 'active'),
    gt(sharedCartParticipant.requestedAt, requestedSince(now)),
  );

const isLiveRequest = (sharedCartId: string, participantId?: string) =>
  and(
    eq(sharedCartParticipant.sharedCartId, sharedCartId),
    eq(sharedCartParticipant.status, 'pending'),
    gt(sharedCartParticipant.requestedAt, requestedSince()),
    participantId ? eq(sharedCartParticipant.id, participantId) : undefined,
  );

const deviceRows = (
  db: DrizzleDB | Tx,
  organizationId: string,
  deviceKey: string,
  now = Date.now(),
): Promise<DeviceRow[]> =>
  db
    .select({
      mode: sharedCart.mode,
      participantId: sharedCartParticipant.id,
      requestedAt: sharedCartParticipant.requestedAt,
      sharedCartId: sharedCart.id,
      status: sharedCartParticipant.status,
    })
    .from(sharedCartParticipant)
    .innerJoin(
      sharedCart,
      eq(sharedCart.id, sharedCartParticipant.sharedCartId),
    )
    .where(
      and(
        eq(sharedCartParticipant.deviceKey, deviceKey),
        eq(sharedCart.organizationId, organizationId),
        gt(sharedCart.lastActivityAt, activeSince(now)),
        isLiveParticipant(now),
      ),
    );

const deviceOf = async (
  db: DrizzleDB | Tx,
  organizationId: string,
  deviceKey: string,
  now = Date.now(),
): Promise<Device> => {
  const rows = await deviceRows(db, organizationId, deviceKey, now);
  return {
    active: rows.find(({ status }) => status === 'active'),
    pending: rows.find(({ status }) => status === 'pending'),
  };
};

const dropStaleRows = (tx: Tx, deviceKey: string, now: number) =>
  tx.delete(sharedCartParticipant).where(
    and(
      eq(sharedCartParticipant.deviceKey, deviceKey),
      or(
        and(
          eq(sharedCartParticipant.status, 'pending'),
          lte(sharedCartParticipant.requestedAt, requestedSince(now)),
        ),
        exists(
          tx
            .select({ id: sharedCart.id })
            .from(sharedCart)
            .where(
              and(
                eq(sharedCart.id, sharedCartParticipant.sharedCartId),
                lte(sharedCart.lastActivityAt, activeSince(now)),
              ),
            ),
        ),
      ),
    ),
  );

const deleteParticipant = (tx: Tx, participantId: string) =>
  tx
    .delete(sharedCartParticipant)
    .where(eq(sharedCartParticipant.id, participantId));

const itemValues = (item: CreateOrderItemDto) => ({
  addOns: item.addOns,
  menuItemId: item.menuItemId,
  modifiers: item.modifiers,
  quantity: item.quantity,
  servingTemperatureLevel: item.servingTemperatureLevel ?? null,
  sweetnessLevel: item.sweetnessLevel ?? null,
});

const countActive = async (tx: Tx, sharedCartId: string) => {
  const [{ active }] = await tx
    .select({ active: count() })
    .from(sharedCartParticipant)
    .where(
      and(
        eq(sharedCartParticipant.sharedCartId, sharedCartId),
        eq(sharedCartParticipant.status, 'active'),
      ),
    );
  return active;
};

const peopleOf = (tx: Tx, sharedCartId: string) =>
  tx
    .select({
      avatar: sharedCartParticipant.avatar,
      id: sharedCartParticipant.id,
      nickname: sharedCartParticipant.nickname,
    })
    .from(sharedCartParticipant)
    .where(eq(sharedCartParticipant.sharedCartId, sharedCartId));

const shownProfile = (person: {
  anonymousAvatar: SharedCartAnimalAvatar;
  avatar: SharedCartAvatar;
  memberProfile: boolean;
  nickname: string;
  sessionId: string | null;
}): { avatar: SharedCartAvatar; nickname: string } =>
  person.memberProfile && !person.sessionId
    ? {
        avatar: person.anonymousAvatar,
        nickname: anonymousNickname(person.anonymousAvatar),
      }
    : { avatar: person.avatar, nickname: person.nickname };

// 送出的品項不再列出；線上付款失敗或逾時沒付的訂單，品項要回來讓大家重新結帳
const isInCart = (db: DrizzleDB | Tx) =>
  or(
    isNull(sharedCartItem.orderId),
    exists(
      db
        .select({ id: order.id })
        .from(order)
        .where(
          and(
            eq(order.id, sharedCartItem.orderId),
            or(
              eq(order.orderStatus, 'OrderProblem'),
              and(
                eq(order.orderStatus, 'OrderCancelled'),
                isNotNull(order.paymentExpiredAt),
              ),
            ),
          ),
        ),
    ),
  );

const isAwaitingPayment = (
  sharedCartId: string | typeof sharedCart.id,
): SQL | undefined =>
  and(
    eq(order.sharedCartId, sharedCartId),
    eq(order.orderStatus, 'OrderPaymentDue'),
    ne(order.paymentMethod, 'Cash'),
  );

const orderItemsOf = (db: DrizzleDB | Tx, sharedCartId: string) =>
  db
    .select({
      addOns: sharedCartItem.addOns,
      anonymousAvatar,
      avatar: sharedCartParticipant.avatar,
      id: sharedCartItem.id,
      memberProfile: sharedCartParticipant.memberProfile,
      menuItemId: sharedCartItem.menuItemId,
      modifiers: sharedCartItem.modifiers,
      nickname: sharedCartParticipant.nickname,
      quantity: sharedCartItem.quantity,
      servingTemperatureLevel: sharedCartItem.servingTemperatureLevel,
      sessionId: session.id,
      sweetnessLevel: sharedCartItem.sweetnessLevel,
    })
    .from(sharedCartItem)
    .innerJoin(
      sharedCartParticipant,
      eq(sharedCartParticipant.id, sharedCartItem.participantId),
    )
    .leftJoin(session, liveSessionOf())
    .where(and(eq(sharedCartItem.sharedCartId, sharedCartId), isInCart(db)))
    .orderBy(asc(sharedCartItem.createdAt), asc(sharedCartItem.id));

const contentsOf = (rows: Awaited<ReturnType<typeof orderItemsOf>>) =>
  JSON.stringify(rows.map((row) => [row.id, itemValues(row)]));

type SharedCartOrder = {
  contents: string;
  items: CreateOrderItemDto[];
  participantId: string;
  participants: {
    participantAvatar: SharedCartAvatar;
    participantNickname: string;
  }[];
  sharedCartId: string;
};

export const sharedCartOrderOf = async (
  db: DrizzleDB,
  organizationId: string,
  qrSecret: string,
  cookies: SharedCartCookies,
  mode: OrderMode,
): Promise<SharedCartOrder> => {
  const deviceKey = verifySharedCartParticipant(
    organizationId,
    qrSecret,
    cookies?.[sharedCartParticipantCookie(organizationId)],
  );
  if (!deviceKey) throw notFoundError('sharedCartNotFound');
  const { active, pending } = await deviceOf(db, organizationId, deviceKey);
  if (!active)
    throw pending
      ? forbiddenError('sharedCartPending')
      : notFoundError('sharedCartNotFound');
  if (active.mode !== mode) throw badRequestError('sharedCartModeMismatch');

  const rows = await orderItemsOf(db, active.sharedCartId);
  if (!rows.length) throw badRequestError('sharedCartEmpty');
  return {
    contents: contentsOf(rows),
    items: rows.map(itemValues),
    participantId: active.participantId,
    participants: rows.map((row) => {
      const { avatar, nickname } = shownProfile(row);
      return { participantAvatar: avatar, participantNickname: nickname };
    }),
    sharedCartId: active.sharedCartId,
  };
};

export const claimSharedCartOrder = async (
  tx: Tx,
  { contents, participantId, sharedCartId }: SharedCartOrder,
  orderId: string,
) => {
  const [cart] = await tx
    .select({
      checkoutLockedAt: sharedCart.checkoutLockedAt,
      checkoutParticipantId: sharedCart.checkoutParticipantId,
      checkoutStartedAt: sharedCart.checkoutStartedAt,
    })
    .from(sharedCart)
    .where(eq(sharedCart.id, sharedCartId))
    .for('update');
  const holder = cart && liveCheckout(cart)?.participantId;
  if (holder !== participantId)
    throw holder
      ? conflictError('sharedCartCheckoutLocked')
      : notFoundError('sharedCartCheckoutNotFound');
  if (contentsOf(await orderItemsOf(tx, sharedCartId)) !== contents)
    throw conflictError('sharedCartItemsChanged');

  await tx
    .update(order)
    .set({ sharedCartParticipantId: participantId })
    .where(eq(order.id, orderId));
  await tx
    .update(sharedCartItem)
    .set({ orderId })
    .where(and(eq(sharedCartItem.sharedCartId, sharedCartId), isInCart(tx)));
  await tx
    .update(sharedCart)
    .set({
      checkoutLockedAt: null,
      checkoutParticipantId: null,
      checkoutStartedAt: null,
      lastActivityAt: new Date(),
    })
    .where(eq(sharedCart.id, sharedCartId));
};

export const releaseSharedCartItems = async (tx: Tx, orderId: string) => {
  await tx
    .update(sharedCartItem)
    .set({ orderId: null })
    .where(eq(sharedCartItem.orderId, orderId));
};

// 付款沒成功、品項回到共享點餐後，已由別張訂單送出
export const isReorderedFromSharedCart = async (
  tx: Tx,
  { id, sharedCartId }: Pick<Order, 'id' | 'sharedCartId'>,
): Promise<boolean> => {
  if (!sharedCartId) return false;

  // 與送單鎖同一列，否則兩邊同時進行時會各自成立
  await tx
    .select({ id: sharedCart.id })
    .from(sharedCart)
    .where(eq(sharedCart.id, sharedCartId))
    .for('no key update');

  const [held] = await tx
    .select({ id: sharedCartItem.id })
    .from(sharedCartItem)
    .where(eq(sharedCartItem.orderId, id))
    .limit(1);
  if (held) return false;

  const placed = alias(order, 'placed');
  const [reordered] = await tx
    .select({ id: order.id })
    .from(order)
    .innerJoin(placed, eq(placed.id, id))
    .where(
      and(
        eq(order.sharedCartId, sharedCartId),
        ne(order.id, id),
        gt(order.createdAt, placed.createdAt),
      ),
    )
    .limit(1);
  return !!reordered;
};

@Injectable()
export class SharedCartsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly orderQrService: OrderQrService,
    private readonly orderPricingService: OrderPricingService,
    private readonly eventEmitter: EventEmitter2,
    private readonly imageStorageService: ImageStorageService,
  ) {}

  private emitUpdated(...sharedCartIds: (string | undefined)[]) {
    for (const sharedCartId of new Set(sharedCartIds))
      if (sharedCartId)
        this.eventEmitter.emit(SHARED_CART_UPDATED_EVENT, {
          sharedCartId,
        } satisfies SharedCartUpdatedEvent);
  }

  private async getOrg(slug: string): Promise<Org> {
    const org = await this.db.query.organization.findFirst({
      where: eq(organization.slug, slug),
      columns: {
        closedAt: true,
        comingSoon: true,
        currency: true,
        driveThruEnabled: true,
        id: true,
        openingDate: true,
      },
    });
    if (!org) throw organizationNotFoundError();
    return { ...org, qrSecret: await this.orderQrService.secretOf(org.id) };
  }

  private async qrTableNumber(
    org: Org,
    qrSessionValue: string | undefined,
    mode: OrderMode,
  ) {
    if (mode === 'pickup') return null;
    assertDriveThruAvailable(org, mode);

    const qrSession = verifyOrderQrSession(
      org.id,
      org.qrSecret,
      qrSessionValue,
    );
    if (mode === 'dineIn') {
      if (
        qrSession?.mode !== mode ||
        !qrSession.tableNumber ||
        !(await findTableNumbers(this.db, org.id)).includes(
          qrSession.tableNumber,
        )
      )
        throw orderBadRequestError('invalidTable');
      return qrSession.tableNumber;
    }
    if (qrSession?.mode !== mode)
      throw orderBadRequestError('inStoreQrCodeRequired');
    return null;
  }

  private profile(
    member: SharedCartUser | null,
    { avatar, nickname }: SharedCartProfileDto,
    others: SharedCartPerson[],
  ) {
    if (avatar === 'member' && !member)
      throw badRequestError('sharedCartMemberAvatarSignInRequired');

    const chosen = avatar ?? (member ? 'member' : randomAnimal(others));
    const memberName = Array.from(
      member?.nameModerationStatus === 'passed'
        ? member.name.replace(UNPRINTABLE_CHARACTERS, '').trim()
        : '',
    )
      .slice(0, SHARED_CART_NICKNAME_MAX_LENGTH)
      .join('');
    const linked =
      member && (chosen === 'member' || (nickname === undefined && memberName))
        ? member
        : null;
    return {
      avatar: chosen,
      nickname:
        nickname ??
        ((nickname === undefined && memberName) ||
          uniqueAnonymousNickname(chosen, others)),
      memberProfile: !!linked,
      sessionId: linked?.sessionId ?? null,
      userId: linked?.id ?? null,
    };
  }

  private anonymizeSignedOut(
    participants: SQL,
    member: SharedCartUser | null,
    db: DrizzleDB | Tx = this.db,
  ) {
    return db
      .update(sharedCartParticipant)
      .set({
        avatar: anonymousAvatar,
        memberProfile: false,
        nickname: sql`case ${anonymousAvatar} ${sql.join(
          SHARED_CART_ANIMAL_AVATARS.map(
            (animal) =>
              sql`when ${animal}::shared_cart_avatar then ${anonymousNickname(animal)}`,
          ),
          sql` `,
        )} end`,
        sessionId: null,
        userId: null,
      })
      .where(
        and(
          participants,
          eq(sharedCartParticipant.memberProfile, true),
          notExists(
            db
              .select({ id: session.id })
              .from(session)
              .where(
                and(
                  liveSessionOf(),
                  member ? eq(session.userId, member.id) : sql`false`,
                ),
              ),
          ),
        ),
      );
  }

  private deviceKeyOf(org: Org, cookies: SharedCartCookies) {
    return verifySharedCartParticipant(
      org.id,
      org.qrSecret,
      cookies?.[sharedCartParticipantCookie(org.id)],
    );
  }

  private requireDeviceKey(org: Org, cookies: SharedCartCookies) {
    const deviceKey = this.deviceKeyOf(org, cookies);
    if (!deviceKey) throw notFoundError('sharedCartNotFound');
    return deviceKey;
  }

  private async requireActive(org: Org, cookies: SharedCartCookies) {
    const deviceKey = this.requireDeviceKey(org, cookies);
    const { active, pending } = await deviceOf(this.db, org.id, deviceKey);
    if (active) return { active, deviceKey };
    if (pending) throw forbiddenError('sharedCartPending');
    throw notFoundError('sharedCartNotFound');
  }

  private async lockCarts(tx: Tx, ids: (string | undefined)[]) {
    const unique = [...new Set(ids.filter((id) => id !== undefined))];
    if (!unique.length) return [];
    return tx
      .select({
        checkoutLockedAt: sharedCart.checkoutLockedAt,
        checkoutParticipantId: sharedCart.checkoutParticipantId,
        checkoutStartedAt: sharedCart.checkoutStartedAt,
        code: sharedCart.code,
        id: sharedCart.id,
        lastActivityAt: sharedCart.lastActivityAt,
        mode: sharedCart.mode,
        tableNumber: sharedCart.tableNumber,
      })
      .from(sharedCart)
      .where(inArray(sharedCart.id, unique))
      .orderBy(asc(sharedCart.id))
      .for('update');
  }

  private async lockDevice(
    tx: Tx,
    organizationId: string,
    deviceKey: string,
    ...extra: (string | undefined)[]
  ) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`shared_cart_device:${deviceKey}`}, 0))`,
    );
    const now = Date.now();
    await dropStaleRows(tx, deviceKey, now);
    const seen = await deviceRows(tx, organizationId, deviceKey, now);
    const locked = await this.lockCarts(tx, [
      ...extra,
      ...seen.map(({ sharedCartId }) => sharedCartId),
    ]);
    return {
      device: await deviceOf(tx, organizationId, deviceKey, now),
      locked,
    };
  }

  private async assertStillActive(
    tx: Tx,
    locked: { id: string; lastActivityAt: Date }[],
    { participantId, sharedCartId }: DeviceRow,
  ) {
    if (
      !locked.some(
        ({ id, lastActivityAt }) =>
          id === sharedCartId && lastActivityAt > activeSince(),
      )
    )
      throw notFoundError('sharedCartNotFound');
    const [participant] = await tx
      .select({ status: sharedCartParticipant.status })
      .from(sharedCartParticipant)
      .where(eq(sharedCartParticipant.id, participantId));
    if (!participant) throw notFoundError('sharedCartNotFound');
    if (participant.status !== 'active')
      throw forbiddenError('sharedCartPending');
  }

  private async leave(
    tx: Tx,
    { participantId, sharedCartId }: DeviceRow,
    blocked: SharedCartErrorCode = 'sharedCartCheckoutLeaveBlocked',
  ) {
    const [cart] = await this.lockCarts(tx, [sharedCartId]);
    if (cart && liveCheckout(cart)) throw conflictError(blocked);
    await deleteParticipant(tx, participantId);
    if (!(await countActive(tx, sharedCartId)))
      await tx.delete(sharedCart).where(eq(sharedCart.id, sharedCartId));
  }

  private async withFreeCode<T>(
    tx: Tx,
    organizationId: string,
    write: (code: string) => Promise<T | undefined>,
  ): Promise<T> {
    for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
      const code = sharedCartCode();
      await tx
        .delete(sharedCart)
        .where(
          and(
            eq(sharedCart.organizationId, organizationId),
            eq(sharedCart.code, code),
            lte(sharedCart.lastActivityAt, activeSince()),
          ),
        );
      const written = await write(code);
      if (written !== undefined) return written;
    }
    throw conflictError('sharedCartLimitReached');
  }

  private insertCart(
    tx: Tx,
    organizationId: string,
    mode: OrderMode,
    tableNumber: number | null,
  ) {
    return this.withFreeCode(tx, organizationId, async (code) => {
      const [created] = await tx
        .insert(sharedCart)
        .values({
          code,
          id: randomUUID(),
          lastActivityAt: new Date(),
          mode,
          organizationId,
          tableNumber,
        })
        .onConflictDoNothing({
          target: [sharedCart.organizationId, sharedCart.code],
        })
        .returning({ id: sharedCart.id });
      return created?.id;
    });
  }

  private rotateCode(tx: Tx, organizationId: string, sharedCartId: string) {
    return this.withFreeCode(tx, organizationId, (code) =>
      tx
        .transaction((savepoint) =>
          savepoint
            .update(sharedCart)
            .set({ code })
            .where(
              and(eq(sharedCart.id, sharedCartId), ne(sharedCart.code, code)),
            )
            .returning({ id: sharedCart.id }),
        )
        .then(
          (updated) => (updated.length ? code : undefined),
          (error: unknown) => {
            if (isUniqueViolation(error)) return undefined;
            throw error;
          },
        ),
    );
  }

  private async view(
    org: Org,
    deviceKey: string,
    member: SharedCartUser | null,
  ): Promise<SharedCartResult> {
    await this.anonymizeSignedOut(
      eq(sharedCartParticipant.deviceKey, deviceKey),
      member,
    );
    const { active, pending } = await deviceOf(this.db, org.id, deviceKey);
    const mine = active ?? pending;
    if (!mine) throw notFoundError('sharedCartNotFound');
    const { participantId, sharedCartId } = mine;

    const people = await this.db
      .select({
        avatar: sharedCartParticipant.avatar,
        id: sharedCartParticipant.id,
        image: user.image,
        nickname: sharedCartParticipant.nickname,
        requestedAt: sharedCartParticipant.requestedAt,
        anonymousAvatar,
        carriedOverAt: sharedCartParticipant.carriedOverAt,
        memberProfile: sharedCartParticipant.memberProfile,
        sessionId: session.id,
        status: sharedCartParticipant.status,
      })
      .from(sharedCartParticipant)
      .leftJoin(user, eq(user.id, sharedCartParticipant.userId))
      .leftJoin(session, liveSessionOf())
      .where(
        and(
          eq(sharedCartParticipant.sharedCartId, sharedCartId),
          isLiveParticipant(),
        ),
      )
      .orderBy(
        asc(sharedCartParticipant.joinedAt),
        asc(sharedCartParticipant.id),
      );
    const me = people.find(({ id }) => id === participantId);
    if (!me) throw notFoundError('sharedCartNotFound');
    const isActive = me.status === 'active';

    const isLiveCart = and(
      eq(sharedCart.id, sharedCartId),
      eq(sharedCart.organizationId, org.id),
      gt(sharedCart.lastActivityAt, activeSince()),
    );
    const [cart] = isActive
      ? await this.db
          .update(sharedCart)
          .set({ lastActivityAt: new Date() })
          .where(isLiveCart)
          .returning()
      : await this.db.select().from(sharedCart).where(isLiveCart);
    if (!cart) throw notFoundError('sharedCartNotFound');

    const items = isActive
      ? await this.db
          .select({
            addOns: sharedCartItem.addOns,
            id: sharedCartItem.id,
            menuItemId: sharedCartItem.menuItemId,
            modifiers: sharedCartItem.modifiers,
            participantId: sharedCartItem.participantId,
            quantity: sharedCartItem.quantity,
            servingTemperatureLevel: sharedCartItem.servingTemperatureLevel,
            sweetnessLevel: sharedCartItem.sweetnessLevel,
          })
          .from(sharedCartItem)
          .where(
            and(eq(sharedCartItem.sharedCartId, cart.id), isInCart(this.db)),
          )
          .orderBy(asc(sharedCartItem.createdAt), asc(sharedCartItem.id))
      : [];
    const [pendingPayment] = isActive
      ? await this.db
          .select({ participantId: order.sharedCartParticipantId })
          .from(order)
          .where(isAwaitingPayment(cart.id))
          .orderBy(desc(order.createdAt))
          .limit(1)
      : [];
    const quote = await this.orderPricingService.quoteOrderItems(
      org.id,
      items,
      cart.mode,
      null,
      { isMember: !!member },
    );

    const profileOf = (person: (typeof people)[number]) => {
      const shown = shownProfile(person);
      return {
        ...shown,
        id: person.id,
        image:
          shown.avatar === 'member'
            ? this.imageStorageService.publicMemberImage(person.image)
            : null,
      };
    };
    const visible = isActive ? people : [];

    return {
      cart: {
        checkout: isActive ? liveCheckout(cart) : null,
        code: isActive ? cart.code : null,
        expiresAt: isActive
          ? new Date(cart.lastActivityAt.getTime() + SHARED_CART_TTL_MS)
          : requestExpiresAt(me),
        items: items.map((item, index) => {
          const {
            prepaidDiscount: _prepaidDiscount,
            staffMealDiscount: _staffMealDiscount,
            ...price
          } = quote.items[index];

          return { ...item, ...price };
        }),
        me: {
          ...profileOf(me),
          anonymous: isAnonymousNickname(shownProfile(me).nickname),
          carriedOverAt: me.carriedOverAt,
          status: me.status,
        },
        mode: cart.mode,
        outgoingRequest:
          active && pending
            ? {
                expiresAt: requestExpiresAt(pending),
                requestedAt: pending.requestedAt,
              }
            : null,
        participants: visible
          .filter(({ status }) => status === 'active')
          .map((person) => ({
            ...profileOf(person),
            isMe: person.id === participantId,
          })),
        pendingPayment: pendingPayment ?? null,
        priceCurrency: org.currency,
        requests: visible
          .filter(({ status }) => status === 'pending')
          .map((person) => ({
            ...profileOf(person),
            expiresAt: requestExpiresAt(person),
            requestedAt: person.requestedAt,
          })),
        subtotal: quote.subtotal,
        socketToken: issueSharedCartSocketToken(
          org.id,
          org.qrSecret,
          deviceKey,
          SHARED_CART_TTL_MS,
        ),
        tableNumber: cart.tableNumber,
      },
      issued: issueSharedCartParticipant(org.id, org.qrSecret, deviceKey),
    };
  }

  async create(
    organizationSlug: string,
    dto: CreateSharedCartDto,
    member: SharedCartUser | null,
    qrSessionValue: string | undefined,
    cookies: SharedCartCookies,
  ) {
    const org = await this.getOrg(organizationSlug);
    await assertCanOrder(this.db, org, { userId: member?.id ?? null });
    const tableNumber = await this.qrTableNumber(org, qrSessionValue, dto.mode);
    const profile = this.profile(member, dto, []);
    const deviceKey =
      this.deviceKeyOf(org, cookies) ?? newSharedCartDeviceKey();

    const left = await this.db.transaction(async (tx) => {
      const { device } = await this.lockDevice(tx, org.id, deviceKey);
      if (device.active) await this.leave(tx, device.active);
      if (device.pending)
        await deleteParticipant(tx, device.pending.participantId);

      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`shared_cart_store:${org.id}`}, 0))`,
      );
      const [{ live }] = await tx
        .select({ live: count() })
        .from(sharedCart)
        .where(
          and(
            eq(sharedCart.organizationId, org.id),
            gt(sharedCart.lastActivityAt, activeSince()),
          ),
        );
      if (live >= SHARED_CART_MAX_PER_STORE)
        throw conflictError('sharedCartLimitReached');

      const sharedCartId = await this.insertCart(
        tx,
        org.id,
        dto.mode,
        tableNumber,
      );
      await tx.insert(sharedCartParticipant).values({
        ...profile,
        deviceKey,
        id: randomUUID(),
        sharedCartId,
        status: 'active',
      });
      return [device.active?.sharedCartId, device.pending?.sharedCartId];
    });
    this.emitUpdated(...left);

    return this.view(org, deviceKey, member);
  }

  async join(
    organizationSlug: string,
    dto: JoinSharedCartDto,
    member: SharedCartUser | null,
    qrSessionValue: string | undefined,
    cookies: SharedCartCookies,
  ) {
    const org = await this.getOrg(organizationSlug);
    await assertCanOrder(this.db, org, { userId: member?.id ?? null });
    await this.qrTableNumber(org, qrSessionValue, dto.mode);
    const deviceKey =
      this.deviceKeyOf(org, cookies) ?? newSharedCartDeviceKey();

    const changed = await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ id: sharedCart.id })
        .from(sharedCart)
        .where(
          and(
            eq(sharedCart.code, dto.code),
            eq(sharedCart.organizationId, org.id),
            eq(sharedCart.mode, dto.mode),
            gt(sharedCart.lastActivityAt, activeSince()),
          ),
        );
      if (!found) throw notFoundError('sharedCartCodeNotFound');

      const { device, locked } = await this.lockDevice(
        tx,
        org.id,
        deviceKey,
        found.id,
      );
      const cart = locked.find(
        ({ code, id, lastActivityAt }) =>
          id === found.id &&
          code === dto.code &&
          lastActivityAt > activeSince(),
      );
      if (!cart) throw notFoundError('sharedCartCodeNotFound');

      if (
        device.active?.sharedCartId === cart.id ||
        device.pending?.sharedCartId === cart.id
      )
        return [];

      if ((await countActive(tx, cart.id)) >= SHARED_CART_MAX_PARTICIPANTS)
        throw conflictError('sharedCartFull');
      await tx
        .delete(sharedCartParticipant)
        .where(
          and(
            eq(sharedCartParticipant.sharedCartId, cart.id),
            eq(sharedCartParticipant.status, 'pending'),
            lte(sharedCartParticipant.requestedAt, requestedSince()),
          ),
        );
      const [{ pending }] = await tx
        .select({ pending: count() })
        .from(sharedCartParticipant)
        .where(isLiveRequest(cart.id));
      if (pending >= SHARED_CART_MAX_PENDING)
        throw conflictError('sharedCartRequestsFull');

      if (device.pending)
        await deleteParticipant(tx, device.pending.participantId);
      await tx.insert(sharedCartParticipant).values({
        ...this.profile(member, dto, await peopleOf(tx, cart.id)),
        deviceKey,
        id: randomUUID(),
        sharedCartId: cart.id,
        status: 'pending',
      });
      return [cart.id, device.pending?.sharedCartId];
    });
    this.emitUpdated(...changed);

    return this.view(org, deviceKey, member);
  }

  async participantCookieName(organizationSlug: string) {
    return sharedCartParticipantCookie(
      await getOrganizationIdBySlug(this.db, organizationSlug),
    );
  }

  async findCurrent(
    organizationSlug: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    const org = await this.getOrg(organizationSlug);
    return this.view(org, this.requireDeviceKey(org, cookies), member);
  }

  updateMe(
    organizationSlug: string,
    { avatar, nickname }: SharedCartProfileDto,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.changeCart(
      organizationSlug,
      member,
      cookies,
      async (tx, { participantId, sharedCartId }) => {
        if (avatar === 'member' && !member)
          throw badRequestError('sharedCartMemberAvatarSignInRequired');

        await this.anonymizeSignedOut(
          eq(sharedCartParticipant.id, participantId),
          member,
          tx,
        );
        if (avatar === undefined && nickname === undefined) return false;

        let newNickname = nickname ?? undefined;
        if (nickname === null) {
          const people = await peopleOf(tx, sharedCartId);
          const me = people.find(({ id }) => id === participantId)!;
          const animalChanged =
            avatar !== undefined && avatar !== 'member' && avatar !== me.avatar;
          if (animalChanged || !isAnonymousNickname(me.nickname))
            newNickname = uniqueAnonymousNickname(
              avatar ?? me.avatar,
              people.filter(({ id }) => id !== participantId),
            );
        }
        await tx
          .update(sharedCartParticipant)
          .set({
            avatar,
            nickname: newNickname,
            ...(avatar === 'member' &&
              member && {
                memberProfile: true,
                sessionId: member.sessionId,
                userId: member.id,
              }),
            ...(avatar !== undefined &&
              avatar !== 'member' &&
              nickname !== undefined && {
                memberProfile: false,
                sessionId: null,
                userId: null,
              }),
          })
          .where(eq(sharedCartParticipant.id, participantId));
      },
    );
  }

  async leaveMe(organizationSlug: string, cookies: SharedCartCookies) {
    const org = await this.getOrg(organizationSlug);
    const deviceKey = this.requireDeviceKey(org, cookies);
    const left = await this.db.transaction(async (tx) => {
      const { device } = await this.lockDevice(tx, org.id, deviceKey);
      const mine = device.active ?? device.pending;
      if (!mine) throw notFoundError('sharedCartNotFound');
      if (device.active) await this.leave(tx, device.active);
      else await deleteParticipant(tx, mine.participantId);
      return mine.sharedCartId;
    });
    this.emitUpdated(left);
  }

  async cancelRequest(organizationSlug: string, cookies: SharedCartCookies) {
    const org = await this.getOrg(organizationSlug);
    const deviceKey = this.requireDeviceKey(org, cookies);
    const cancelled = await this.db.transaction(async (tx) => {
      const { device } = await this.lockDevice(tx, org.id, deviceKey);
      if (!device.pending) throw notFoundError('sharedCartRequestNotFound');
      await deleteParticipant(tx, device.pending.participantId);
      return device.pending.sharedCartId;
    });
    this.emitUpdated(cancelled);
  }

  private async decide(
    organizationSlug: string,
    requestId: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
    approve: boolean,
  ) {
    const org = await this.getOrg(organizationSlug);
    await assertCanOrder(this.db, org, { userId: member?.id ?? null });
    const { active: approver, deviceKey } = await this.requireActive(
      org,
      cookies,
    );
    const { sharedCartId } = approver;

    const changed = await this.db.transaction(async (tx) => {
      const liveRequest = () =>
        tx
          .select({ deviceKey: sharedCartParticipant.deviceKey })
          .from(sharedCartParticipant)
          .where(isLiveRequest(sharedCartId, requestId));
      const [seen] = await liveRequest();
      if (!seen) throw notFoundError('sharedCartRequestNotFound');
      const locked = approve
        ? (await this.lockDevice(tx, org.id, seen.deviceKey, sharedCartId))
            .locked
        : await this.lockCarts(tx, [sharedCartId]);
      await this.assertStillActive(tx, locked, approver);
      const [request] = await liveRequest();
      if (!request) throw notFoundError('sharedCartRequestNotFound');

      if (!approve) {
        await deleteParticipant(tx, requestId);
        await this.rotateCode(tx, org.id, sharedCartId);
        return [sharedCartId];
      }
      const cart = locked.find(({ id }) => id === sharedCartId);
      const holder = cart && liveCheckout(cart)?.participantId;
      if (holder && holder !== approver.participantId)
        throw conflictError('sharedCartCheckoutLocked');
      if ((await countActive(tx, sharedCartId)) >= SHARED_CART_MAX_PARTICIPANTS)
        throw conflictError('sharedCartFull');

      const left = (await deviceOf(tx, org.id, request.deviceKey)).active;
      if (left) await this.leave(tx, left, 'sharedCartApplicantCheckoutLocked');
      await tx
        .update(sharedCartParticipant)
        .set({ joinedAt: new Date(), status: 'active' })
        .where(eq(sharedCartParticipant.id, requestId));
      return [sharedCartId, left?.sharedCartId];
    });
    this.emitUpdated(...changed);

    return this.view(org, deviceKey, member);
  }

  approveRequest(
    organizationSlug: string,
    requestId: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.decide(organizationSlug, requestId, member, cookies, true);
  }

  rejectRequest(
    organizationSlug: string,
    requestId: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.decide(organizationSlug, requestId, member, cookies, false);
  }

  private async changeCart<T = undefined>(
    organizationSlug: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
    change: (
      tx: Tx,
      active: DeviceRow,
      org: Org,
      prepared: T,
    ) => Promise<boolean | void>,
    prepare?: (org: Org, active: DeviceRow) => Promise<T>,
  ) {
    const org = await this.getOrg(organizationSlug);
    await assertCanOrder(this.db, org, { userId: member?.id ?? null });
    const { active, deviceKey } = await this.requireActive(org, cookies);
    const prepared = (await prepare?.(org, active)) as T;

    const changed = await this.db.transaction(async (tx) => {
      const locked = await this.lockCarts(tx, [active.sharedCartId]);
      await this.assertStillActive(tx, locked, active);
      const holder = liveCheckout(locked[0])?.participantId;
      if (holder && holder !== active.participantId)
        throw conflictError('sharedCartCheckoutLocked');
      return change(tx, active, org, prepared);
    });
    if (changed !== false) this.emitUpdated(active.sharedCartId);

    return this.view(org, deviceKey, member);
  }

  private async validItems(
    org: Org,
    { mode }: DeviceRow,
    items: CreateOrderItemDto[],
  ) {
    await this.orderPricingService.resolveOrderItems(
      org.id,
      items,
      mode,
      availableAtFor(mode),
    );
    return items;
  }

  private async carriedOverItems(
    org: Org,
    { mode }: DeviceRow,
    items: CreateOrderItemDto[],
  ) {
    const prices = await this.orderPricingService.resolveEachOrderItem(
      org.id,
      items,
      mode,
      availableAtFor(mode),
      { combineLimits: true },
    );
    const accepted: CreateOrderItemDto[] = [];
    const rejected: SharedCartRejectedItem[] = [];
    prices.forEach((price, index) => {
      if (price instanceof HttpException)
        rejected.push({ index, ...unavailableReasonOf(price) });
      else accepted.push(items[index]);
    });
    return { accepted, rejected };
  }

  async addItems(
    organizationSlug: string,
    { carryOver, items }: AddSharedCartItemsDto,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ): Promise<SharedCartAddItemsResult> {
    let rejected: SharedCartRejectedItem[] = [];
    const { cart, issued } = await this.changeCart<CreateOrderItemDto[]>(
      organizationSlug,
      member,
      cookies,
      async (tx, { participantId, sharedCartId }, _org, accepted) => {
        if (carryOver) {
          const marked = await tx
            .update(sharedCartParticipant)
            .set({ carriedOverAt: new Date() })
            .where(
              and(
                eq(sharedCartParticipant.id, participantId),
                isNull(sharedCartParticipant.carriedOverAt),
              ),
            )
            .returning({ id: sharedCartParticipant.id });
          if (!marked.length)
            throw conflictError('sharedCartAlreadyCarriedOver');
        }
        if (!accepted.length) return;
        const [{ held }] = await tx
          .select({ held: count() })
          .from(sharedCartItem)
          .where(
            and(eq(sharedCartItem.sharedCartId, sharedCartId), isInCart(tx)),
          );
        if (held + accepted.length > SHARED_CART_MAX_ITEMS)
          throw conflictError('sharedCartItemsFull', {
            max: SHARED_CART_MAX_ITEMS,
          });
        const addedAt = Date.now();
        await tx.insert(sharedCartItem).values(
          accepted.map((item, index) => ({
            ...itemValues(item),
            createdAt: new Date(addedAt + index),
            id: randomUUID(),
            participantId,
            sharedCartId,
          })),
        );
      },
      async (org, active) => {
        if (!carryOver) return this.validItems(org, active, items);
        const carried = await this.carriedOverItems(org, active, items);
        rejected = carried.rejected;
        return carried.accepted;
      },
    );
    return { cart: Object.assign(cart, { rejected }), issued };
  }

  updateItem(
    organizationSlug: string,
    itemId: string,
    item: CreateOrderItemDto,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.changeCart(
      organizationSlug,
      member,
      cookies,
      async (tx, { sharedCartId }) => {
        const updated = await tx
          .update(sharedCartItem)
          .set(itemValues(item))
          .where(
            and(
              eq(sharedCartItem.id, itemId),
              eq(sharedCartItem.sharedCartId, sharedCartId),
              isInCart(tx),
            ),
          )
          .returning({ id: sharedCartItem.id });
        if (!updated.length) throw notFoundError('sharedCartItemNotFound');
      },
      (org, active) => this.validItems(org, active, [item]),
    );
  }

  removeItem(
    organizationSlug: string,
    itemId: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.changeCart(
      organizationSlug,
      member,
      cookies,
      async (tx, { sharedCartId }) => {
        const removed = await tx
          .delete(sharedCartItem)
          .where(
            and(
              eq(sharedCartItem.id, itemId),
              eq(sharedCartItem.sharedCartId, sharedCartId),
              isInCart(tx),
            ),
          )
          .returning({ id: sharedCartItem.id });
        if (!removed.length) throw notFoundError('sharedCartItemNotFound');
      },
    );
  }

  removeParticipant(
    organizationSlug: string,
    targetId: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.changeCart(
      organizationSlug,
      member,
      cookies,
      async (tx, { participantId, sharedCartId }, org) => {
        if (targetId === participantId)
          throw badRequestError('sharedCartRemoveSelf');
        const removed = await tx
          .delete(sharedCartParticipant)
          .where(
            and(
              eq(sharedCartParticipant.id, targetId),
              eq(sharedCartParticipant.sharedCartId, sharedCartId),
              eq(sharedCartParticipant.status, 'active'),
            ),
          )
          .returning({ id: sharedCartParticipant.id });
        if (!removed.length)
          throw notFoundError('sharedCartParticipantNotFound');
        await this.rotateCode(tx, org.id, sharedCartId);
      },
    );
  }

  acquireCheckout(
    organizationSlug: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.changeCart(
      organizationSlug,
      member,
      cookies,
      async (tx, { participantId, sharedCartId }) => {
        const [cart] = await tx
          .select({
            checkoutLockedAt: sharedCart.checkoutLockedAt,
            checkoutParticipantId: sharedCart.checkoutParticipantId,
            checkoutStartedAt: sharedCart.checkoutStartedAt,
          })
          .from(sharedCart)
          .where(eq(sharedCart.id, sharedCartId));
        const renewed = liveCheckout(cart)?.participantId === participantId;
        const now = new Date();
        const startedAt = checkoutStartFor(cart, now);
        if (startedAt.getTime() <= now.getTime() - SHARED_CART_CHECKOUT_MAX_MS)
          throw conflictError('sharedCartCheckoutExpired');
        await tx
          .update(sharedCart)
          .set({
            checkoutLockedAt: now,
            checkoutParticipantId: participantId,
            checkoutStartedAt: startedAt,
          })
          .where(eq(sharedCart.id, sharedCartId));
        return !renewed;
      },
    );
  }

  releaseCheckout(
    organizationSlug: string,
    member: SharedCartUser | null,
    cookies: SharedCartCookies,
  ) {
    return this.changeCart(
      organizationSlug,
      member,
      cookies,
      async (tx, { participantId, sharedCartId }) => {
        const released = await tx
          .update(sharedCart)
          .set({ checkoutLockedAt: null })
          .where(
            and(
              eq(sharedCart.id, sharedCartId),
              eq(sharedCart.checkoutParticipantId, participantId),
              gt(sharedCart.checkoutLockedAt, checkoutLockedSince()),
              gt(sharedCart.checkoutStartedAt, checkoutStartedSince()),
            ),
          )
          .returning({ id: sharedCart.id });
        if (!released.length) throw notFoundError('sharedCartCheckoutNotFound');
      },
    );
  }

  async socketCartsOf(organizationId: string, socketToken: string) {
    const deviceKey = verifySharedCartSocketToken(
      organizationId,
      await this.orderQrService.secretOf(organizationId),
      socketToken,
    );
    if (!deviceKey) return [];
    const rows = await deviceRows(this.db, organizationId, deviceKey);
    return rows.map(({ participantId, sharedCartId }) => ({
      participantId,
      sharedCartId,
    }));
  }

  async liveParticipantIdsOf(sharedCartId: string) {
    const rows = await this.db
      .select({ id: sharedCartParticipant.id })
      .from(sharedCartParticipant)
      .where(
        and(
          eq(sharedCartParticipant.sharedCartId, sharedCartId),
          isLiveParticipant(),
        ),
      );
    return new Set(rows.map(({ id }) => id));
  }

  // 付款還沒結果就失效的話，沒付成功時放回的品項會跟著消失
  async keepAwaitingPayment() {
    const awaiting = this.db
      .select({ id: sharedCart.id })
      .from(sharedCart)
      .where(
        and(
          gt(sharedCart.lastActivityAt, activeSince()),
          exists(
            this.db
              .select({ id: order.id })
              .from(order)
              .where(isAwaitingPayment(sharedCart.id)),
          ),
        ),
      )
      .for('update', { skipLocked: true });
    await this.db
      .update(sharedCart)
      .set({ lastActivityAt: new Date() })
      .where(inArray(sharedCart.id, awaiting));
  }

  async purgeExpired() {
    const carts = await this.db
      .delete(sharedCart)
      .where(lte(sharedCart.lastActivityAt, activeSince()))
      .returning({ id: sharedCart.id });
    const requests = await this.db
      .delete(sharedCartParticipant)
      .where(
        and(
          eq(sharedCartParticipant.status, 'pending'),
          lte(sharedCartParticipant.requestedAt, requestedSince()),
        ),
      )
      .returning({ id: sharedCartParticipant.id });
    return { carts: carts.length, requests: requests.length };
  }
}
