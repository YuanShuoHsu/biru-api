import { ApiProperty } from '@nestjs/swagger';

import { IsInt, Max, Min } from 'class-validator';

import { MAX_GAME_SCORE } from '../game-rules.js';

export class GameRunDto {
  @ApiProperty() id: string;
}

export class SubmitGameRunDto {
  @ApiProperty({ maximum: MAX_GAME_SCORE, minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(MAX_GAME_SCORE)
  score: number;
}
