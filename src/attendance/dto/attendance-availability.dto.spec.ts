import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { SaveAttendanceAvailabilityDto } from './attendance-availability.dto.js';

const errorsOf = async (fields: Record<string, unknown>) =>
  (
    await validate(
      plainToInstance(SaveAttendanceAvailabilityDto, {
        weekly: [],
        exceptions: [],
        ...fields,
      }),
    )
  ).map(({ property }) => property);

describe('SaveAttendanceAvailabilityDto', () => {
  it('接受 HH:mm 時段、24:00 結束與整天不可上班的例外', async () => {
    expect(
      await errorsOf({
        weekly: [{ weekday: 0, startTime: '00:00', endTime: '24:00' }],
        exceptions: [
          { date: '2026-12-24' },
          { date: '2026-12-31', startTime: '09:00', endTime: '12:00' },
        ],
      }),
    ).toEqual([]);
  });

  it.each([
    { weekday: 7, startTime: '09:00', endTime: '12:00' },
    { weekday: 1, startTime: '24:00', endTime: '24:00' },
    { weekday: 1, startTime: '9:00', endTime: '12:00' },
    { weekday: 1, startTime: '09:00', endTime: '24:30' },
  ])('拒絕不正確的每週時段 %o', async (slot) => {
    expect(await errorsOf({ weekly: [slot] })).toEqual(['weekly']);
  });

  it.each([
    { date: '2026-02-30' },
    { date: '2026/12/24' },
    { date: '2026-12-24', startTime: '09:00' },
    { date: '2026-12-24', endTime: '12:00' },
    { date: '2026-12-24', startTime: null, endTime: '12:00' },
  ])('拒絕不正確的例外 %o', async (exception) => {
    expect(await errorsOf({ exceptions: [exception] })).toEqual(['exceptions']);
  });

  it('限制筆數', async () => {
    const slot = { weekday: 1, startTime: '09:00', endTime: '10:00' };
    expect(await errorsOf({ weekly: Array(51).fill(slot) })).toEqual([
      'weekly',
    ]);
    expect(
      await errorsOf({ exceptions: Array(401).fill({ date: '2026-12-24' }) }),
    ).toEqual(['exceptions']);
  });
});
