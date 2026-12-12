import { passkeyRelyingParty } from './passkey-relying-party.js';

describe('passkeyRelyingParty', () => {
  it('前後台在不同子網域時，以共同的上層網域為 rpID', () => {
    expect(
      passkeyRelyingParty([
        'https://stage.birucoffee.com',
        'https://stage-admin.birucoffee.com',
      ]),
    ).toEqual({
      rpID: 'birucoffee.com',
      origin: [
        'https://stage.birucoffee.com',
        'https://stage-admin.birucoffee.com',
      ],
    });
  });

  it('本機以 localhost 為 rpID，origin 保留 port', () => {
    expect(
      passkeyRelyingParty(['http://localhost:3000', 'http://localhost:3002/']),
    ).toEqual({
      rpID: 'localhost',
      origin: ['http://localhost:3000', 'http://localhost:3002'],
    });
  });

  it('其中一個就是上層網域時，以它為 rpID', () => {
    expect(
      passkeyRelyingParty([
        'https://birucoffee.com',
        'https://admin.birucoffee.com',
      ]).rpID,
    ).toBe('birucoffee.com');
  });

  it('只共用頂級網域時拒絕', () => {
    expect(() =>
      passkeyRelyingParty(['https://biru.com', 'https://admin.example.com']),
    ).toThrow();
  });

  it('沒有設定網址時用 plugin 預設值', () => {
    expect(passkeyRelyingParty([undefined, undefined])).toEqual({});
  });
});
