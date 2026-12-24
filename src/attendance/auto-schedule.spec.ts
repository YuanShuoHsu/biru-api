import {
  autoSchedule,
  type HourRange,
  type ScheduleCandidate,
  shiftOfHours,
} from './auto-schedule.js';
import { scheduledWorkSeconds } from './attendance-rules.js';

const hoursBetween = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);

const need = (teamId: string | null, from: number, to: number, missing = 1) =>
  hoursBetween(from, to).map((hour) => ({ teamId, hour, missing }));

const person = (
  id: string,
  teamIds: string[],
  [from, to]: [number, number],
  { maxShifts = Infinity, worked = 0 } = {},
): ScheduleCandidate => {
  const shifts: HourRange[] = [];
  return {
    id,
    teamIds: new Set(teamIds),
    availableHours: new Set(hoursBetween(from, to)),
    weeklySeconds: () =>
      shifts.reduce(
        (total, range) => total + scheduledWorkSeconds(shiftOfHours(range)),
        worked,
      ),
    canWork: ({ fromHour, toHour }) =>
      shifts.length < maxShifts &&
      shifts.every(
        (shift) => shift.toHour <= fromHour || shift.fromHour >= toHour,
      ),
    assign: (range) => shifts.push(range),
  };
};

describe('autoSchedule', () => {
  it('一個人補滿八小時的需求，每班工時不超過八小時', () => {
    const { planned, unfilled } = autoSchedule(need('bar', 9, 18), [
      person('amy', ['bar'], [0, 24]),
    ]);

    expect(planned).toEqual([
      { employeeId: 'amy', teamId: 'bar', fromHour: 9, toHour: 18 },
    ]);
    expect(unfilled).toEqual([]);
  });

  it('營業時間比一班長時，第二個人的班往前重疊，接手同組休息的時段', () => {
    const { planned, unfilled } = autoSchedule(need('bar', 10, 21), [
      person('amy', ['bar'], [0, 24], { maxShifts: 1 }),
      person('ben', ['bar'], [0, 24], { maxShifts: 1 }),
    ]);

    expect(planned).toHaveLength(2);
    const [first, second] = planned;
    expect(first.fromHour).toBe(10);
    expect(second.toHour).toBe(21);
    expect(second.fromHour).toBeLessThan(first.toHour);
    expect(unfilled).toEqual([]);
  });

  it('同樣適合時，先排本週工時較少的人', () => {
    const { planned } = autoSchedule(need('bar', 9, 13), [
      person('amy', ['bar'], [0, 24], { worked: 3600 }),
      person('ben', ['bar'], [0, 24]),
    ]);

    expect(planned.map(({ employeeId }) => employeeId)).toEqual(['ben']);
  });

  it('先排只有少數人能上的時段，把那個人留給沒有別人能上的班', () => {
    const { planned, unfilled } = autoSchedule(
      [...need('bar', 9, 13), ...need('bar', 33, 37)],
      [
        person('amy', ['bar'], [0, 48], { maxShifts: 1 }),
        person('ben', ['bar'], [0, 24], { maxShifts: 1 }),
      ],
    );

    expect(
      planned.map(({ employeeId, fromHour }) => [employeeId, fromHour]),
    ).toEqual([
      ['ben', 9],
      ['amy', 33],
    ]);
    expect(unfilled).toEqual([]);
  });

  it('只排團隊成員；沒有指定團隊的缺口誰都能補', () => {
    const { planned, unfilled } = autoSchedule(
      [...need('kitchen', 9, 13), ...need(null, 9, 13)],
      [person('amy', ['bar'], [0, 24])],
    );

    expect(planned).toEqual([
      { employeeId: 'amy', teamId: null, fromHour: 9, toHour: 13 },
    ]);
    expect(unfilled).toEqual([{ teamId: 'kitchen', fromHour: 9, toHour: 13 }]);
  });

  it('不把班排到沒空的時段，沒人能補的標成缺人，太長的拆成數段', () => {
    const { planned, unfilled } = autoSchedule(need('bar', 8, 24), [
      person('amy', ['bar'], [8, 12]),
    ]);

    expect(planned).toEqual([
      { employeeId: 'amy', teamId: 'bar', fromHour: 8, toHour: 12 },
    ]);
    expect(unfilled).toEqual([
      { teamId: 'bar', fromHour: 12, toHour: 18 },
      { teamId: 'bar', fromHour: 18, toHour: 24 },
    ]);
  });

  it('同一時段缺兩個人時列兩筆，少於一人的零頭不列', () => {
    expect(
      autoSchedule([...need('bar', 9, 11), ...need('bar', 11, 13, 2.5)], [])
        .unfilled,
    ).toEqual([
      { teamId: 'bar', fromHour: 9, toHour: 13 },
      { teamId: 'bar', fromHour: 11, toHour: 13 },
    ]);
    expect(autoSchedule(need('bar', 9, 11, 0.5), []).unfilled).toEqual([]);
  });
});
