import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateOrganizationWifiDto } from './organization-wifi.dto.js';

const errorsOf = async (fields: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateOrganizationWifiDto, fields))).map(
    ({ property }) => property,
  );

describe('UpdateOrganizationWifiDto', () => {
  it.each([
    { ssid: '', password: '' },
    { ssid: 'Biru Coffee', password: '' },
    { ssid: 'Biru Coffee', password: '12345678' },
    { ssid: 'Biru Coffee', password: 'abc' },
    { ssid: 'Biru Coffee', password: '0123456789abcdefABCDEF'.padEnd(64, '0') },
    { ssid: 'a'.repeat(32), password: '~'.repeat(63) },
    { ssid: '碧露咖啡碧露咖啡碧露', password: 'pass word!' },
  ])('accepts %j', async (fields) => {
    expect(await errorsOf(fields)).toEqual([]);
  });

  it('以 bytes 計算名稱長度', async () => {
    expect(
      await errorsOf({ ssid: '碧露咖啡碧露咖啡碧露咖', password: '' }),
    ).toEqual(['ssid']);
  });

  it('拒絕超過 32 bytes 的孤立 surrogate 而不是丟錯', async () => {
    expect(await errorsOf({ ssid: '\ud800'.repeat(11), password: '' })).toEqual(
      ['ssid'],
    );
  });

  it.each([
    'g'.repeat(64),
    'a'.repeat(65),
    '碧露咖啡碧露咖啡',
    'tab\tpassword',
  ])('rejects password %j', async (password) => {
    expect(await errorsOf({ ssid: 'Biru Coffee', password })).toEqual([
      'password',
    ]);
  });
});
