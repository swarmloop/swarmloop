import { Body, Controller, Post, Query } from '@nestjs/common';
import Joi from 'joi';
import type { UploadView } from '../contract/documents/attachments';
import { input } from '../core/input/pipe';
import { AttachmentStore } from '../history/files/attachment-store';

const uploadQuery = Joi.object({ name: Joi.string().trim().min(1).required() });

@Controller()
export class UploadsController {
  constructor(private readonly attachments: AttachmentStore) {}

  /** Keeps one file for a message or a new run to take by its id. The body parser of this route caps the size. */
  @Post('uploads')
  upload(
    @Query(input(uploadQuery)) { name }: { name: string },
    @Body(input(Joi.binary().required())) bytes: Buffer,
  ): Promise<UploadView> {
    return this.attachments.stage(name, bytes);
  }
}
