import { IsString, Matches, MaxLength, ValidateBy } from 'class-validator';

export class UpdateOrganizationWifiDto {
  // https://standards.ieee.org/ieee/802.11/7028/
  @IsString()
  @MaxLength(32)
  @ValidateBy({
    name: 'ssidByteLength',
    validator: {
      // class-validator 的 IsByteLength 遇到孤立 surrogate 會丟 URIError 變成 500
      validate: (value) =>
        typeof value === 'string' && Buffer.byteLength(value) <= 32,
    },
  })
  ssid: string;

  // https://android.googlesource.com/platform/prebuilts/fullsdk/sources/android-29/+/refs/heads/androidx-sqlite-release/com/android/server/wifi/WifiConfigurationUtil.java
  @IsString()
  @MaxLength(64)
  @Matches(/^(?:[\x20-\x7e]{1,63}|[\da-f]{64})?$/i)
  password: string;
}

export class OrganizationWifiResponseDto {
  ssid: string;

  password: string;
}
