// 暫時用的：在測試資料庫用真的 MemberTiersService 走一遍時間軸，做出會員等級頁的各種狀態
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';

const RealDate = Date;
const DAY = 86_400_000;

type Step = { daysAgo: number; points: number };
const SCENARIOS: Record<string, Step[]> = {
  starter: [{ daysAgo: 20, points: 12 }],
  justSilver: [
    { daysAgo: 210, points: 60 },
    { daysAgo: 0, points: 50 },
  ],
  justGold: [
    { daysAgo: 210, points: 60 },
    { daysAgo: 120, points: 50 },
    { daysAgo: 0, points: 92 },
  ],
  expiring: [
    { daysAgo: 345, points: 200 },
    { daysAgo: 100, points: 70 },
  ],
  retained: [
    { daysAgo: 200, points: 200 },
    { daysAgo: 60, points: 110 },
  ],
  downgraded: [
    { daysAgo: 375, points: 200 },
    { daysAgo: 200, points: 80 },
  ],
};

async function main() {
  const [email, scenario] = process.argv.slice(2);
  const steps = SCENARIOS[scenario];
  if (!process.env.DATABASE_URL?.includes('biru_e2e') || !steps)
    throw new Error('only for the e2e database');

  const { db } = await import('../src/db/index.js');
  const { pointTransaction, user } = await import('../src/db/schema/index.js');
  const { MemberTiersService } =
    await import('../src/member-tiers/member-tiers.service.js');
  const { toExpiresAt } = await import('../src/points/point-expiry.js');

  const start = RealDate.now();
  let clock = start;
  class FakeDate extends RealDate {
    constructor(...args: [] | [number | string | Date]) {
      super(args.length ? args[0] : clock);
    }
    static now() {
      return clock;
    }
  }
  globalThis.Date = FakeDate as DateConstructor;

  try {
    const [{ id: userId }] = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email));
    const service = new MemberTiersService(db);

    for (let daysAgo = steps[0].daysAgo; daysAgo >= 0; daysAgo--) {
      clock = start - daysAgo * DAY;
      await service.expireDue();
      const step = steps.find((candidate) => candidate.daysAgo === daysAgo);
      if (!step) continue;
      await db.transaction(async (tx) => {
        await tx.insert(pointTransaction).values({
          id: randomUUID(),
          createdAt: new Date(),
          expiresAt: toExpiresAt(new Date()),
          points: step.points,
          remainingPoints: step.points,
          type: 'earn',
          userId,
        });
        await service.upgrade(tx, userId);
      });
    }
    clock = start;
    console.log(JSON.stringify(await service.getMine(userId)));
  } finally {
    globalThis.Date = RealDate;
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
