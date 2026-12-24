// https://better-auth.com/docs/plugins/2fa

import { Inject, Injectable } from '@nestjs/common';

import { and, eq, like, or, sql } from 'drizzle-orm';

import type { Transaction } from '../attendance/attendance-audit.js';
import { runInAuthTransaction } from '../auth/auth-transaction.js';
import { writeAuditEvent } from '../auth/hooks.js';
import {
  passkey,
  session,
  twoFactor,
  user,
  verification,
} from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import { badRequestError, notFoundError } from './user-errors.js';

@Injectable()
export class TwoFactorResetService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mailsService: MailsService,
  ) {}

  async reset(userId: string, actorId: string): Promise<void> {
    if (userId === actorId) throw badRequestError('cannotResetOwnTwoFactor');

    const target = await this.db.transaction((tx) =>
      this.removeCredentials(tx, userId, actorId),
    );

    await this.mailsService.onTwoFactorReset({ user: target });
  }

  private async removeCredentials(
    tx: Transaction,
    userId: string,
    actorId: string,
  ) {
    const [target] = await tx
      .select({
        email: user.email,
        lang: user.lang,
        name: user.name,
        twoFactorEnabled: user.twoFactorEnabled,
      })
      .from(user)
      .where(eq(user.id, userId))
      .for('update');
    if (!target) throw notFoundError('userNotFound');

    const removedPasskeys = await tx
      .delete(passkey)
      .where(eq(passkey.userId, userId))
      .returning({ id: passkey.id });
    // 驗證器金鑰與備用碼不能在 deleted_record 多留一份
    await tx.execute(
      sql`SELECT set_config('app.skip_deleted_record', 'on', true)`,
    );
    const removedTwoFactors = await tx
      .delete(twoFactor)
      .where(eq(twoFactor.userId, userId))
      .returning({ id: twoFactor.id });
    if (
      !target.twoFactorEnabled &&
      !removedTwoFactors.length &&
      !removedPasskeys.length
    )
      throw badRequestError('nothingToReset');

    await tx
      .update(user)
      .set({ twoFactorEnabled: false })
      .where(eq(user.id, userId));
    await tx
      .delete(verification)
      .where(
        and(
          like(verification.identifier, 'trust-device-%'),
          eq(verification.value, userId),
        ),
      );
    const revokedSessions = await tx
      .delete(session)
      .where(or(eq(session.userId, userId), eq(session.impersonatedBy, userId)))
      .returning({ id: session.id });

    const [actor] = await tx
      .select({ id: user.id, name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, actorId));
    await runInAuthTransaction(tx, () =>
      writeAuditEvent(actor, {
        target: { resource: 'user', id: userId },
        changes: {
          twoFactorReset: { before: false, after: true },
          ...(revokedSessions.length > 0 && {
            revokedSessions: { before: null, after: revokedSessions.length },
          }),
        },
      }),
    );

    return target;
  }
}
