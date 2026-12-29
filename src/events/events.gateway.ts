import { ForbiddenException, Inject, Logger, UseFilters } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Interval } from '@nestjs/schedule';
import {
  Ack,
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { AllowAnonymous, AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import { I18n, I18nContext } from 'nestjs-i18n';

import { FindOrderMenuDto } from './dto/find-order-menu.dto.js';
import { JoinMemberBarcodeDto } from './dto/join-member-barcode.dto.js';
import { JoinOrderDto } from './dto/join-order.dto.js';
import { JoinOrdersBoardDto } from './dto/join-orders-board.dto.js';
import { JoinSharedCartDto } from './dto/join-shared-cart.dto.js';
import { JoinTabletDto } from './dto/join-tablet.dto.js';
import type { LowStockReachedEvent } from './low-stock-reached.event.js';
import { LOW_STOCK_REACHED_EVENT } from './low-stock-reached.event.js';
import type { MemberBarcodeUsedEvent } from './member-barcode-used.event.js';
import { MEMBER_BARCODE_USED_EVENT } from './member-barcode-used.event.js';
import type { MenuUpdatedEvent } from './menu-updated.event.js';
import { MENU_UPDATED_EVENT } from './menu-updated.event.js';
import type { OrderFiredEvent } from './order-fired.event.js';
import { ORDER_FIRED_EVENT } from './order-fired.event.js';
import type { OrderStatusUpdatedEvent } from './order-status-updated.event.js';
import { ORDER_STATUS_UPDATED_EVENT } from './order-status-updated.event.js';
import type { OrderUpdatedEvent } from './order-updated.event.js';
import { ORDER_UPDATED_EVENT } from './order-updated.event.js';
import type { ReservationUpdatedEvent } from './reservation-updated.event.js';
import { RESERVATION_UPDATED_EVENT } from './reservation-updated.event.js';
import type { ServiceCallUpdatedEvent } from './service-call.event.js';
import { SERVICE_CALL_UPDATED_EVENT } from './service-call.event.js';
import type { SharedCartUpdatedEvent } from './shared-cart-updated.event.js';
import { SHARED_CART_UPDATED_EVENT } from './shared-cart-updated.event.js';
import type { TabletRevokedEvent } from './tablet-revoked.event.js';
import { TABLET_REVOKED_EVENT } from './tablet-revoked.event.js';
import type { WaitlistUpdatedEvent } from './waitlist-updated.event.js';
import { WAITLIST_UPDATED_EVENT } from './waitlist-updated.event.js';

import { Namespace, Socket } from 'socket.io';
import type { Auth } from '../auth/index.js';
import { hasTwoFactorSession } from '../auth/login-method.js';
import { isAuthorized } from '../auth/permissions.js';
import { AllWsExceptionsFilter } from '../common/filters/all-ws-exceptions.filter.js';
import { twoFactorRequiredError } from '../common/utils/two-factor-required-error.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { OrderMenuResponseDto } from '../menus/dto/order-menu-response.dto.js';
import { findOrganizationRoles } from '../menus/guards/organization-roles.js';
import { PublicMenusService } from '../menus/menus-public.service.js';
import type { PrepEstimateResponseDto } from '../orders/dto/prep-estimate-response.dto.js';
import { OrdersService, toOrderViewer } from '../orders/orders.service.js';
import { PrepEstimateService } from '../orders/prep-estimate.service.js';
import { SharedCartsService } from '../shared-carts/shared-carts.service.js';
import { isValidTabletSocketToken } from '../tablets/tablet-credentials.js';
import { TabletsService } from '../tablets/tablets.service.js';
import type { WaitlistStatusResponseDto } from '../waitlist/dto/waitlist-response.dto.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';

const ORGANIZATION_ROOM_PREFIX = 'org:';
const organizationRoom = (organizationId: string) =>
  `${ORGANIZATION_ROOM_PREFIX}${organizationId}`;
const orderRoom = (orderId: string) => `order:${orderId}`;
const ORDERS_BOARD_ROOM_PREFIX = 'orders-board:';
const ordersBoardRoom = (organizationId: string) =>
  `${ORDERS_BOARD_ROOM_PREFIX}${organizationId}`;
const PUBLIC_ORDERS_BOARD_ROOM_PREFIX = 'public-orders-board:';
const publicOrdersBoardRoom = (organizationId: string) =>
  `${PUBLIC_ORDERS_BOARD_ROOM_PREFIX}${organizationId}`;

const PREP_ESTIMATE_ROOM_PREFIXES = [
  ORGANIZATION_ROOM_PREFIX,
  ORDERS_BOARD_ROOM_PREFIX,
  PUBLIC_ORDERS_BOARD_ROOM_PREFIX,
];

const waitlistRoom = (organizationId: string) => `waitlist:${organizationId}`;
const publicWaitlistRoom = (organizationId: string) =>
  `public-waitlist:${organizationId}`;

const reservationsRoom = (organizationId: string) =>
  `reservations:${organizationId}`;

const inventoryRoom = (organizationId: string) => `inventory:${organizationId}`;

const sharedCartRoom = (sharedCartId: string) => `shared-cart:${sharedCartId}`;
const sharedCartsRequest = (organizationId: string) =>
  `shared-carts:${organizationId}`;

const memberBarcodeRoom = (userId: string) => `member-barcode:${userId}`;

const tabletRoom = (tabletId: string) => `tablet:${tabletId}`;

const PUBLIC_BOARD_REFRESH_MS = 60 * 1000;

const MAX_REQUESTED_ROOMS = 100;
const MAX_ROOM_REQUEST_FIELD_LENGTH = 64;

const isRoomRequestField = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_ROOM_REQUEST_FIELD_LENGTH;

type GatewaySocketData = {
  userId?: string;
  requestedRooms?: Map<string, string>;
  sharedCarts?: Map<string, { organizationId: string; participantId: string }>;
  sharedCartJoins?: number;
};

type RoomRequest = { room: string; accessToken: string };

const byOrganization =
  (toRoom: (organizationId: string) => string) =>
  ({ organizationId }: Record<string, unknown>): RoomRequest | undefined =>
    isRoomRequestField(organizationId)
      ? { room: toRoom(organizationId), accessToken: '' }
      : undefined;

const byAccessToken =
  (key: string, toRoom: (id: string) => string) =>
  (body: Record<string, unknown>): RoomRequest | undefined => {
    const id = body[key];
    const token = body.accessToken ?? '';
    return isRoomRequestField(id) && isRoomRequestField(token)
      ? { room: toRoom(id), accessToken: token }
      : undefined;
  };

const ROOM_REQUESTS = new Map<
  string,
  (body: Record<string, unknown>) => RoomRequest | undefined
>([
  ['Order', byAccessToken('orderId', orderRoom)],
  ['OrderMenu', byOrganization(organizationRoom)],
  ['OrdersBoard', byOrganization(ordersBoardRoom)],
  ['PublicOrdersBoard', byOrganization(publicOrdersBoardRoom)],
  ['Waitlist', byOrganization(waitlistRoom)],
  ['PublicWaitlist', byOrganization(publicWaitlistRoom)],
  ['Reservations', byOrganization(reservationsRoom)],
  ['Inventory', byOrganization(inventoryRoom)],
  ['SharedCart', byOrganization(sharedCartsRequest)],
  ['Tablet', byAccessToken('tabletId', tabletRoom)],
  ['MemberBarcode', byAccessToken('userId', memberBarcodeRoom)],
]);

const requestedRooms = (client: Socket) =>
  ((client.data as GatewaySocketData).requestedRooms ??= new Map());

@AllowAnonymous()
@UseFilters(AllWsExceptionsFilter)
@WebSocketGateway({
  namespace: '/menus',
  cors: {
    origin: [process.env.NEXT_URL!, process.env.NEXT_ADMIN_URL!],
    credentials: true,
  },
})
export class EventsGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Namespace;

  private readonly logger = new Logger(EventsGateway.name);
  private readonly pushedPrepEstimates = new Map<string, string>();
  private readonly duePrepEstimates = new Set<string>();
  private readonly prepEstimateRuns = new Map<string, number>();

  constructor(
    private readonly authService: AuthService<Auth>,
    private readonly publicMenusService: PublicMenusService,
    private readonly ordersService: OrdersService,
    private readonly prepEstimateService: PrepEstimateService,
    private readonly waitlistService: WaitlistService,
    private readonly sharedCartsService: SharedCartsService,
    private readonly tabletsService: TabletsService,
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
  ) {}

  handleConnection(client: Socket) {
    client.onAny((event: unknown, body: unknown) => {
      if (typeof event !== 'string' || typeof body !== 'object' || !body)
        return;
      const [, verb, target] =
        /^(join|leave)(\w+)$/.exec(
          event === 'orderMenu' ? 'joinOrderMenu' : event,
        ) ?? [];
      const request =
        target && ROOM_REQUESTS.get(target)?.(body as Record<string, unknown>);
      if (!request) return;

      const requested = requestedRooms(client);
      if (verb === 'leave') requested.delete(request.room);
      else if (
        requested.has(request.room) ||
        requested.size < MAX_REQUESTED_ROOMS
      )
        requested.set(request.room, request.accessToken);
    });
  }

  @SubscribeMessage('orderMenu')
  async findOrderMenu(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId, lang }: FindOrderMenuDto,
    @Ack() ack?: (menu: OrderMenuResponseDto | null) => void,
  ) {
    await this.joinIfRequested(client, organizationRoom(organizationId));

    ack?.(await this.publicMenusService.findOrderMenu(organizationId, lang));
  }

  @SubscribeMessage('leaveOrderMenu')
  async leaveOrderMenu(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(
      client,
      organizationRoom(organizationId),
    );
  }

  @OnEvent(MENU_UPDATED_EVENT)
  handleMenuUpdated({ organizationId }: MenuUpdatedEvent) {
    this.server.to(organizationRoom(organizationId)).emit('menuUpdated');
  }

  @SubscribeMessage('joinOrder')
  async joinOrder(
    @ConnectedSocket() client: Socket,
    @MessageBody() { accessToken, orderId }: JoinOrderDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    return this.settleJoin(
      client,
      orderRoom(orderId),
      i18n,
      async () => {
        const session = await this.authService.api.getSession({
          headers: fromNodeHeaders(client.handshake.headers),
        });
        return this.ordersService.canReadOrderById(
          orderId,
          toOrderViewer(session),
          accessToken ?? null,
        );
      },
      accessToken ?? '',
    );
  }

  @SubscribeMessage('leaveOrder')
  async leaveOrder(
    @ConnectedSocket() client: Socket,
    @MessageBody() { orderId }: JoinOrderDto,
  ) {
    await this.leaveUnlessRequestedAgain(client, orderRoom(orderId));
  }

  @OnEvent(ORDER_STATUS_UPDATED_EVENT)
  handleOrderStatusUpdated({
    orderId,
    orderStatus,
    organizationId,
  }: OrderStatusUpdatedEvent) {
    this.server.to(orderRoom(orderId)).emit('orderStatusUpdated', {
      orderStatus,
    });
    void this.emitToAuthorized(
      ordersBoardRoom(organizationId),
      organizationId,
      { order: ['read'] },
      'orderUpdated',
    );
    this.server
      .to(publicOrdersBoardRoom(organizationId))
      .emit('orderBoardUpdated');

    this.refreshSubscribedPrepEstimate(organizationId);
  }

  @OnEvent(ORDER_UPDATED_EVENT)
  handleOrderUpdated({
    orderId,
    organizationId,
    prepEstimateChanged,
  }: OrderUpdatedEvent) {
    this.server.to(orderRoom(orderId)).emit('orderUpdated');
    void this.emitToAuthorized(
      ordersBoardRoom(organizationId),
      organizationId,
      { order: ['read'] },
      'orderUpdated',
    );

    if (prepEstimateChanged) this.refreshSubscribedPrepEstimate(organizationId);
  }

  @OnEvent(SERVICE_CALL_UPDATED_EVENT)
  handleServiceCallUpdated({
    organizationId,
    tableNumber,
  }: ServiceCallUpdatedEvent) {
    this.server
      .to(organizationRoom(organizationId))
      .emit('tableServiceCallsUpdated', { tableNumber });
    void this.emitToAuthorized(
      ordersBoardRoom(organizationId),
      organizationId,
      { order: ['read'] },
      'serviceCallsUpdated',
    );
  }

  @OnEvent(ORDER_FIRED_EVENT)
  handleOrderFired({ organizationId }: OrderFiredEvent) {
    this.server
      .to(publicOrdersBoardRoom(organizationId))
      .emit('orderBoardUpdated');
  }

  // in-memory adapter 只看得到本機的連線，API 水平擴充後要改用 fetchSockets() 或共用 adapter
  // https://socket.io/docs/v4/server-api/#serverfetchsockets
  isOrdersBoardWatched(organizationId: string): boolean {
    return this.server.adapter.rooms.has(ordersBoardRoom(organizationId));
  }

  private refreshSubscribedPrepEstimate(organizationId: string) {
    if (
      PREP_ESTIMATE_ROOM_PREFIXES.some((prefix) =>
        this.server.adapter.rooms.has(`${prefix}${organizationId}`),
      )
    )
      this.schedulePrepEstimate(organizationId);
  }

  @SubscribeMessage('joinPublicOrdersBoard')
  async joinPublicOrdersBoard(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.joinIfRequested(client, publicOrdersBoardRoom(organizationId));

    return this.ordersService.listPublicBoardByOrganizationId(organizationId);
  }

  @SubscribeMessage('leavePublicOrdersBoard')
  async leavePublicOrdersBoard(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(
      client,
      publicOrdersBoardRoom(organizationId),
    );
  }

  @Interval(PUBLIC_BOARD_REFRESH_MS)
  refreshPublicOrdersBoards() {
    for (const room of this.server.adapter.rooms.keys())
      if (room.startsWith(PUBLIC_ORDERS_BOARD_ROOM_PREFIX))
        this.server.to(room).emit('orderBoardUpdated');
  }

  @Interval(PUBLIC_BOARD_REFRESH_MS)
  async refreshPrepEstimates() {
    const subscribed = new Set<string>();
    for (const room of this.server.adapter.rooms.keys())
      for (const prefix of PREP_ESTIMATE_ROOM_PREFIXES)
        if (room.startsWith(prefix)) subscribed.add(room.slice(prefix.length));

    for (const organizationId of this.prepEstimateRuns.keys())
      if (!subscribed.has(organizationId)) {
        this.pushedPrepEstimates.delete(organizationId);
        this.prepEstimateRuns.delete(organizationId);
      }

    try {
      const existing = await this.prepEstimateService.existingOrganizationIds([
        ...subscribed,
      ]);
      for (const organizationId of existing)
        this.schedulePrepEstimate(organizationId);
    } catch (error) {
      this.logger.error('出餐時間估算失敗', error);
    }
  }

  private schedulePrepEstimate(organizationId: string) {
    if (this.duePrepEstimates.has(organizationId)) return;
    this.duePrepEstimates.add(organizationId);

    setImmediate(() => {
      this.duePrepEstimates.delete(organizationId);
      const run = (this.prepEstimateRuns.get(organizationId) ?? 0) + 1;
      this.prepEstimateRuns.set(organizationId, run);

      this.prepEstimateService
        .findByOrganizationId(organizationId)
        .then((estimate) => {
          if (this.prepEstimateRuns.get(organizationId) === run)
            this.pushPrepEstimate(organizationId, estimate);
        })
        .catch((error: unknown) =>
          this.logger.error(`出餐時間估算失敗：${organizationId}`, error),
        );
    });
  }

  private pushPrepEstimate(
    organizationId: string,
    estimate: PrepEstimateResponseDto | null,
  ) {
    const value = JSON.stringify(estimate);
    if (!estimate || this.pushedPrepEstimates.get(organizationId) === value)
      return;
    this.pushedPrepEstimates.set(organizationId, value);

    this.server
      .to([
        organizationRoom(organizationId),
        ordersBoardRoom(organizationId),
        publicOrdersBoardRoom(organizationId),
      ])
      .emit('prepEstimateUpdated', estimate);
  }

  @SubscribeMessage('joinOrdersBoard')
  joinOrdersBoard(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    return this.joinStoreRoom(
      client,
      organizationId,
      ordersBoardRoom(organizationId),
      { order: ['read'] },
      i18n,
    );
  }

  @SubscribeMessage('leaveOrdersBoard')
  async leaveOrdersBoard(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(
      client,
      ordersBoardRoom(organizationId),
    );
  }

  @OnEvent(WAITLIST_UPDATED_EVENT)
  handleWaitlistUpdated({ organizationId }: WaitlistUpdatedEvent) {
    void this.emitToAuthorized(
      waitlistRoom(organizationId),
      organizationId,
      { waitlist: ['read'] },
      'waitlistUpdated',
    );
    this.server
      .to(publicWaitlistRoom(organizationId))
      .emit('publicWaitlistUpdated');
  }

  @SubscribeMessage('joinPublicWaitlist')
  async joinPublicWaitlist(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ): Promise<WaitlistStatusResponseDto> {
    await this.joinIfRequested(client, publicWaitlistRoom(organizationId));

    return this.waitlistService.getPublicStatusByOrganizationId(organizationId);
  }

  @SubscribeMessage('leavePublicWaitlist')
  async leavePublicWaitlist(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(
      client,
      publicWaitlistRoom(organizationId),
    );
  }

  @SubscribeMessage('joinWaitlist')
  joinWaitlist(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    return this.joinStoreRoom(
      client,
      organizationId,
      waitlistRoom(organizationId),
      { waitlist: ['read'] },
      i18n,
    );
  }

  @SubscribeMessage('leaveWaitlist')
  async leaveWaitlist(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(client, waitlistRoom(organizationId));
  }

  @OnEvent(RESERVATION_UPDATED_EVENT)
  handleReservationUpdated({ organizationId }: ReservationUpdatedEvent) {
    void this.emitToAuthorized(
      reservationsRoom(organizationId),
      organizationId,
      { reservation: ['read'] },
      'reservationsUpdated',
    );
  }

  @SubscribeMessage('joinReservations')
  joinReservations(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    return this.joinStoreRoom(
      client,
      organizationId,
      reservationsRoom(organizationId),
      { reservation: ['read'] },
      i18n,
    );
  }

  @SubscribeMessage('leaveReservations')
  async leaveReservations(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(
      client,
      reservationsRoom(organizationId),
    );
  }

  @SubscribeMessage('joinInventory')
  joinInventory(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    return this.joinStoreRoom(
      client,
      organizationId,
      inventoryRoom(organizationId),
      { inventory: ['read'] },
      i18n,
    );
  }

  @SubscribeMessage('leaveInventory')
  async leaveInventory(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(client, inventoryRoom(organizationId));
  }

  @OnEvent(LOW_STOCK_REACHED_EVENT)
  handleLowStockReached({ organizationId, ingredients }: LowStockReachedEvent) {
    void this.emitToAuthorized(
      inventoryRoom(organizationId),
      organizationId,
      { inventory: ['read'] },
      'lowStockReached',
      { organizationId, ingredients },
    );
  }

  @SubscribeMessage('joinSharedCart')
  joinSharedCart(
    @ConnectedSocket() client: Socket,
    @MessageBody() { accessToken, organizationId }: JoinSharedCartDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    const data = client.data as GatewaySocketData;
    const room = sharedCartsRequest(organizationId);
    const ticket = `#${(data.sharedCartJoins = (data.sharedCartJoins ?? 0) + 1)}`;
    const requested = requestedRooms(client);
    if (requested.has(room)) requested.set(room, ticket);

    let carts: { participantId: string; sharedCartId: string }[] = [];
    return this.settleJoin(
      client,
      room,
      i18n,
      async () => {
        carts = await this.sharedCartsService.socketCartsOf(
          organizationId,
          accessToken,
        );
        return carts.length > 0;
      },
      ticket,
      async () => {
        await this.leaveSharedCarts(client, organizationId);
        const joined = (data.sharedCarts ??= new Map());
        for (const { participantId, sharedCartId } of carts)
          joined.set(sharedCartId, { organizationId, participantId });
        await client.join(
          carts.map(({ sharedCartId }) => sharedCartRoom(sharedCartId)),
        );
      },
      () => this.leaveSharedCarts(client, organizationId),
    );
  }

  @SubscribeMessage('leaveSharedCart')
  async leaveSharedCart(
    @ConnectedSocket() client: Socket,
    @MessageBody() { organizationId }: JoinOrdersBoardDto,
  ) {
    await this.leaveUnlessRequestedAgain(
      client,
      sharedCartsRequest(organizationId),
      () => this.leaveSharedCarts(client, organizationId),
    );
  }

  @OnEvent(SHARED_CART_UPDATED_EVENT)
  async handleSharedCartUpdated({ sharedCartId }: SharedCartUpdatedEvent) {
    const room = sharedCartRoom(sharedCartId);
    try {
      const sockets = await this.server.in(room).fetchSockets();
      if (!sockets.length) return;
      this.server.to(room).emit('sharedCartUpdated');

      const live =
        await this.sharedCartsService.liveParticipantIdsOf(sharedCartId);
      for (const socket of sockets) {
        const joined = (socket.data as GatewaySocketData).sharedCarts;
        if (!live.has(joined?.get(sharedCartId)?.participantId ?? ''))
          socket.leave(room);
      }
    } catch (error) {
      this.logger.error(`推播失敗：${room} sharedCartUpdated`, error);
    }
  }

  @SubscribeMessage('joinTablet')
  joinTablet(
    @ConnectedSocket() client: Socket,
    @MessageBody() { accessToken = '', tabletId }: JoinTabletDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    return this.settleJoin(
      client,
      tabletRoom(tabletId),
      i18n,
      async () =>
        isValidTabletSocketToken(tabletId, accessToken) &&
        this.tabletsService.isActive(tabletId),
      accessToken,
    );
  }

  @SubscribeMessage('leaveTablet')
  async leaveTablet(
    @ConnectedSocket() client: Socket,
    @MessageBody() { tabletId }: JoinTabletDto,
  ) {
    await this.leaveUnlessRequestedAgain(client, tabletRoom(tabletId));
  }

  @OnEvent(TABLET_REVOKED_EVENT)
  handleTabletRevoked({ tabletId }: TabletRevokedEvent) {
    const room = tabletRoom(tabletId);
    this.server.to(room).emit('tabletRevoked', { tabletId });
    this.server.in(room).socketsLeave(room);
  }

  @SubscribeMessage('joinMemberBarcode')
  joinMemberBarcode(
    @ConnectedSocket() client: Socket,
    @MessageBody() { userId }: JoinMemberBarcodeDto,
    @I18n() i18n: I18nContext<I18nTranslations>,
  ) {
    return this.settleJoin(
      client,
      memberBarcodeRoom(userId),
      i18n,
      async () => {
        const session = await this.authService.api.getSession({
          headers: fromNodeHeaders(client.handshake.headers),
        });
        return session?.user.id === userId;
      },
    );
  }

  @SubscribeMessage('leaveMemberBarcode')
  async leaveMemberBarcode(
    @ConnectedSocket() client: Socket,
    @MessageBody() { userId }: JoinMemberBarcodeDto,
  ) {
    await this.leaveUnlessRequestedAgain(client, memberBarcodeRoom(userId));
  }

  @OnEvent(MEMBER_BARCODE_USED_EVENT)
  handleMemberBarcodeUsed({
    nonce,
    organizationName,
    userId,
  }: MemberBarcodeUsedEvent) {
    this.server
      .to(memberBarcodeRoom(userId))
      .emit('memberBarcodeUsed', { nonce, organizationName });
  }

  private async leaveSharedCarts(client: Socket, organizationId: string) {
    const joined = (client.data as GatewaySocketData).sharedCarts;
    for (const [sharedCartId, cart] of joined ?? [])
      if (cart.organizationId === organizationId) {
        joined?.delete(sharedCartId);
        await client.leave(sharedCartRoom(sharedCartId));
      }
  }

  private async joinStoreRoom(
    client: Socket,
    organizationId: string,
    room: string,
    action: Record<string, string[]>,
    i18n: I18nContext<I18nTranslations>,
  ) {
    return this.settleJoin(client, room, i18n, async () => {
      const session = await this.authService.api.getSession({
        headers: fromNodeHeaders(client.handshake.headers),
      });
      const userId = session?.user.id;
      if (!userId) return false;

      const role = (
        await findOrganizationRoles(this.db, organizationId, [userId])
      ).get(userId);
      if (!role) return false;
      if (!hasTwoFactorSession(session))
        throw twoFactorRequiredError(
          undefined,
          i18n.t('common.exceptions.twoFactorRequired'),
        );
      if (!isAuthorized(role, action)) return false;

      (client.data as GatewaySocketData).userId = userId;
      return true;
    });
  }

  private async settleJoin(
    client: Socket,
    room: string,
    i18n: I18nContext<I18nTranslations>,
    authorize: () => Promise<boolean>,
    accessToken = '',
    enter = () => client.join(room),
    exit = () => client.leave(room),
  ) {
    const result = await authorize().then(
      (authorized) => ({ authorized }),
      (error: unknown) => ({ authorized: false, error }),
    );

    const requested = requestedRooms(client);
    if (requested.get(room) === accessToken) {
      if (result.authorized) await enter();
      else {
        requested.delete(room);
        await exit();
      }
    }

    if ('error' in result) throw result.error;
    if (!result.authorized)
      throw new ForbiddenException({
        error: 'Forbidden',
        code: 'forbidden',
        message: i18n.t('common.exceptions.forbidden'),
      });

    return true;
  }

  private async joinIfRequested(client: Socket, room: string) {
    if (requestedRooms(client).has(room)) await client.join(room);
  }

  private async leaveUnlessRequestedAgain(
    client: Socket,
    room: string,
    exit = () => client.leave(room),
  ) {
    if (!requestedRooms(client).has(room)) await exit();
  }

  private async emitToAuthorized(
    room: string,
    organizationId: string,
    action: Record<string, string[]>,
    event: string,
    ...args: unknown[]
  ) {
    try {
      const sockets = await this.server.in(room).fetchSockets();
      if (!sockets.length) return;

      const userIds = sockets.map(
        ({ data }) => (data as GatewaySocketData).userId,
      );
      const roles = await findOrganizationRoles(this.db, organizationId, [
        ...new Set(userIds.filter((userId) => userId !== undefined)),
      ]);
      const authorized: string[] = [];
      sockets.forEach((socket, index) => {
        const role = roles.get(userIds[index] ?? '');
        if (role && isAuthorized(role, action)) authorized.push(socket.id);
        else socket.leave(room);
      });

      if (authorized.length) this.server.to(authorized).emit(event, ...args);
    } catch (error) {
      this.logger.error(`推播失敗：${room} ${event}`, error);
    }
  }
}
