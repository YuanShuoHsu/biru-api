import type { Request, Response } from 'express';

import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { CLOUD_PRNT_PATH, parseCloudPrntPoll } from '../printers/cloud-prnt.js';
import { BASIC_CHALLENGE } from '../printers/utils/basic-auth.js';

import { LabelPrinterService } from './label-printer.service.js';

const MEDIA_TYPE = 'image/png';

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

// https://star-m.jp/products/s_print/sdk/StarCloudPRNT/manual/en/protocol-reference/http-method-reference/index.html
@AllowAnonymous()
@Controller()
export class CloudPrntController {
  constructor(private readonly labelPrinterService: LabelPrinterService) {}

  @All(CLOUD_PRNT_PATH)
  @SkipThrottle()
  @ApiExcludeEndpoint()
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    const printer = await this.labelPrinterService.authenticate(
      req.headers.authorization,
    );
    if (!printer) {
      res.status(401).set('WWW-Authenticate', BASIC_CHALLENGE).end();
      return;
    }

    const token = textOf(req.query.token);

    switch (req.method) {
      case 'POST': {
        const poll = parseCloudPrntPoll(req.body);
        if (!poll) {
          res.status(400).end();
          return;
        }

        const jobToken = await this.labelPrinterService.poll(printer, poll);
        res.json(
          jobToken
            ? { jobReady: true, jobToken, mediaTypes: [MEDIA_TYPE] }
            : { jobReady: false },
        );
        return;
      }
      case 'GET': {
        if (![MEDIA_TYPE, ''].includes(textOf(req.query.type))) {
          res.status(415).end();
          return;
        }

        const png = await this.labelPrinterService.take(printer, token);
        if (!png) {
          res.status(404).end();
          return;
        }

        res
          .set({
            // 手撕版沒有裁刀，只送到撕紙位置
            'X-Star-Cut': 'none; feed=true',
            'X-Star-ImageDitherPattern': 'none',
          })
          .type(MEDIA_TYPE)
          .send(png);
        return;
      }
      case 'DELETE':
        await this.labelPrinterService.confirm(
          printer,
          token,
          textOf(req.query.code),
        );
        res.status(200).end();
        return;
      default:
        res.status(405).set('Allow', 'DELETE, GET, POST').end();
    }
  }
}
