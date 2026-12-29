import { Logger } from '@nestjs/common';
import { Client } from 'pg';

import { db } from './index.js';

describe('資料庫連線中斷', () => {
  const pool = db.$client;
  const disconnected = new Error('terminating connection');
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    error.mockRestore();
  });

  it('閒置連線中斷時只記錄，不讓行程結束', () => {
    expect(() => pool.emit('error', disconnected, new Client())).not.toThrow();
    expect(error).toHaveBeenCalledOnce();
  });

  it('借出中的連線中斷時只記錄，不讓行程結束', () => {
    const client = new Client();
    pool.emit('acquire', client);

    expect(() => client.emit('error', disconnected)).not.toThrow();
    expect(error).toHaveBeenCalledOnce();
  });

  it('歸還後不留下監聽器，重複借出不會累積', () => {
    const client = new Client();

    for (let times = 0; times < 3; times++) {
      pool.emit('acquire', client);
      expect(client.listenerCount('error')).toBe(1);
      pool.emit('release', undefined, client);
    }

    expect(client.listenerCount('error')).toBe(0);
  });
});

it('等不到空出的連線時逾時，不會無限期等待', () => {
  expect(db.$client.options.connectionTimeoutMillis).toBeGreaterThan(0);
});
