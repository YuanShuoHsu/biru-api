import { IsString, Matches, MaxLength, ValidateBy } from 'class-validator';

// https://standards.ieee.org/ieee/802.11/7028/
export class UpdateOrganizationWifiDto {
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

  @IsString()
  @MaxLength(63)
  @Matches(/^(?:[\x20-\x7e]{8,63})?$/)
  password: string;
}

export class OrganizationWifiResponseDto {
  ssid: string;

  password: string;
}
