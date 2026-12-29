import { Logger } from '@nestjs/common';
import type { CronOptions } from '@nestjs/schedule';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';

import { TasksService } from './tasks.service.js';

const crons = Object.entries(
  Object.getOwnPropertyDescriptors(TasksService.prototype),
).flatMap(([name, { value }]) => {
  const options =
    typeof value === 'function'
      ? (Reflect.getMetadata('SCHEDULE_CRON_OPTIONS', value as object) as
          (CronOptions & { cronTime: string }) | undefined)
      : undefined;

  return options ? [{ name, options, run: value as () => Promise<void> }] : [];
});

describe('TasksService 的所有排程', () => {
  it('指定幾點執行的排程都以台灣時間計算，每小時與每分鐘的不受時區影響', () => {
    const missing = crons.filter(({ options: { cronTime, timeZone } }) => {
      const hour = cronTime.split(' ').at(-4)!;

      return /^\d+(,\d+)*$/.test(hour) && timeZone !== PLATFORM_TIMEZONE;
    });

    expect(missing.map(({ name }) => name)).toEqual([]);
  });

  it.each(crons)(
    '$name 呼叫的服務失敗時記錄錯誤而不拋出，也不影響其他排程',
    async ({ run }) => {
      const failing = vi.fn(() => Promise.reject(new Error('db down')));
      const service = new (
        TasksService as unknown as new (...args: unknown[]) => TasksService
      )(
        ...Array.from(
          { length: TasksService.length },
          () => new Proxy({}, { get: () => failing }),
        ),
      );
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(run.call(service)).resolves.toBeUndefined();

      expect(failing).toHaveBeenCalled();
      expect(logged).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Error),
      );
      logged.mockRestore();
    },
  );
});
