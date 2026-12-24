import type { UserSession } from '@thallesp/nestjs-better-auth';

import type { Auth } from '../auth/index.js';
import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { AttendanceShiftsController } from './attendance-shifts.controller.js';

describe('AttendanceShiftsController 電子簽署同意', () => {
  it.each([true, false])(
    '平台管理員模擬登入時不能代替員工送出 agreed = %s',
    (agreed) => {
      const setMealSignature = vi.fn();
      const controller = new AttendanceShiftsController(
        {} as never,
        {} as never,
        {} as never,
        { setMealSignature } as never,
      );
      const req = {
        memberRole: 'member',
        organizationId: 'org',
      } as AuthRequest;
      const sessionOf = (session: object) =>
        ({ session, user: { id: 'amy' } }) as UserSession<Auth>;

      expect(() =>
        controller.setMyMealSignature(
          req,
          sessionOf({ impersonatedBy: 'root' }),
          { agreed },
        ),
      ).toThrow('Forbidden');
      expect(setMealSignature).not.toHaveBeenCalled();

      void controller.setMyMealSignature(req, sessionOf({}), { agreed });
      expect(setMealSignature).toHaveBeenCalledExactlyOnceWith(
        { organizationId: 'org', role: 'member', userId: 'amy' },
        agreed,
      );
    },
  );
});
