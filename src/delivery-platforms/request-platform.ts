import { BadGatewayException } from '@nestjs/common';

import { type AxiosResponse, isAxiosError } from 'axios';
import { firstValueFrom, type Observable } from 'rxjs';

// axios 的錯誤帶著請求標頭與登入內容，不能原樣往外拋進 log 與 Sentry
export const requestPlatform = async <T>(
  name: string,
  request: Observable<AxiosResponse<T>>,
): Promise<T> => {
  try {
    return (await firstValueFrom(request)).data;
  } catch (error) {
    if (!isAxiosError(error)) throw error;
    throw new BadGatewayException(
      `${name} ${error.response?.status ?? error.code ?? 'no response'}`,
    );
  }
};
