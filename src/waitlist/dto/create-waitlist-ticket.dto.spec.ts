import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateWaitlistTicketDto,
  StaffWaitlistTicketDto,
} from './create-waitlist-ticket.dto.js';

const toDto = (phoneNumber: string) =>
  plainToInstance(CreateWaitlistTicketDto, {
    name: '王小明',
    partySize: 2,
    phoneNumber,
  });

describe('CreateWaitlistTicketDto', () => {
  it.each([
    '+886912345678',
    '+886 912 345 678',
    '+886-912-345-678',
    '+886 0912345678',
    '(+886)912345678',
  ])('同一支電話的不同寫法 %s 都存成同一個 E.164', async (phoneNumber) => {
    const dto = toDto(phoneNumber);

    expect(await validate(dto)).toEqual([]);
    expect(dto.phoneNumber).toBe('+886912345678');
  });

  it.each(['0912345678', 'abc'])(
    '解析不了的電話 %s 仍被拒絕',
    async (phoneNumber) => {
      expect(
        (await validate(toDto(phoneNumber))).map(({ property }) => property),
      ).toEqual(['phoneNumber']);
    },
  );
});

describe('StaffWaitlistTicketDto', () => {
  const toStaffDto = (lang: unknown) =>
    plainToInstance(StaffWaitlistTicketDto, {
      lang,
      name: '王小明',
      partySize: 2,
      phoneNumber: '+886912345678',
    });

  it.each([undefined, 'en', 'zh-TW'])('接受語言 %s', async (lang) => {
    expect(await validate(toStaffDto(lang))).toEqual([]);
  });

  it.each([null, 'fr', ''])('拒絕語言 %s', async (lang) => {
    expect(
      (await validate(toStaffDto(lang))).map(({ property }) => property),
    ).toEqual(['lang']);
  });
});
