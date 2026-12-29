import type { ConfigService } from '@nestjs/config';

const DEFAULT_DAILY_LIMIT = 50;

export const emailCampaignDailyLimit = (config: ConfigService): number =>
  Number(
    config.get<string>('EMAIL_CAMPAIGN_DAILY_LIMIT') || DEFAULT_DAILY_LIMIT,
  );
